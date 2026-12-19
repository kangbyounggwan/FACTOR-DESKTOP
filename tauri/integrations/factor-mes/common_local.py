"""Local development only. TLS is trusted by this build, not by Windows."""

import argparse
import asyncio
import hashlib
import json
import ssl
import os
from datetime import datetime, timedelta, timezone
from ipaddress import ip_address
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
LOCAL_PORT = 41793


def local_model_name(settings):
    """Prefer the dedicated Desktop setting, while honoring legacy local overrides."""
    from common_chat import DEFAULT_MODEL

    return settings.get("FACTOR_CLAUDE_MODEL", settings.get("CLAUDE_MODEL_SYNTH", DEFAULT_MODEL))


def local_model_key(settings):
    """Select one credential before starting the server, never on provider errors."""
    default = "local" if "LOCAL_ANTHROPIC_API_KEY" in settings else "deployment"
    source = settings.get("FACTOR_LOCAL_MODEL_SOURCE", default)
    if source not in ("local", "deployment"):
        raise ValueError("FACTOR_LOCAL_MODEL_SOURCE must be local or deployment")
    name = "LOCAL_ANTHROPIC_API_KEY" if source == "local" else "ANTHROPIC_API_KEY"
    value = (settings.get(name) or "").strip()
    if not value:
        raise ValueError(f"Missing {name} in the server model file")
    return value


def prepare(folder: Path):
    from cryptography import x509
    from cryptography.hazmat.primitives.asymmetric import rsa
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.x509.oid import NameOID, ExtendedKeyUsageOID

    # Generate a new private CA and discard its signing key after signing one leaf.
    # The leaf's private key is the server operator's file. The app takes ca.der only.
    folder.mkdir(mode=0o700, parents=True, exist_ok=False)
    now = datetime.now(timezone.utc)

    def cert(name, subject_key, signer, issuer, ca):
        subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, name)])
        builder = (
            x509.CertificateBuilder()
            .subject_name(subject)
            .issuer_name(issuer or subject)
            .serial_number(x509.random_serial_number())
            .public_key(subject_key.public_key())
            .not_valid_before(now - timedelta(minutes=5))
            .not_valid_after(now + timedelta(days=30))
            .add_extension(
                x509.BasicConstraints(ca=ca, path_length=0 if ca else None), critical=True
            )
            .add_extension(
                x509.KeyUsage(not ca, False, not ca, False, False, ca, ca, None, None),
                critical=True,
            )
            .add_extension(
                x509.SubjectKeyIdentifier.from_public_key(subject_key.public_key()), critical=False
            )
            .add_extension(
                x509.AuthorityKeyIdentifier.from_issuer_public_key(signer.public_key()),
                critical=False,
            )
        )
        if not ca:
            builder = builder.add_extension(
                x509.SubjectAlternativeName([x509.IPAddress(ip_address("127.0.0.1"))]),
                critical=False,
            )
            builder = builder.add_extension(
                x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False
            )
        return builder.sign(signer, hashes.SHA256())

    root_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    root = cert("FACTOR temporary local test root", root_key, root_key, None, True)
    leaf_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    leaf = cert("127.0.0.1", leaf_key, root_key, root.subject, False)
    (folder / "ca.der").write_bytes(root.public_bytes(serialization.Encoding.DER))
    (folder / "server.pem").write_bytes(leaf.public_bytes(serialization.Encoding.PEM))
    key_file = folder / "private-key.pem"
    key_file.touch(mode=0o600, exist_ok=False)
    key_file.write_bytes(
        leaf_key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )
    )
    print("Prepared local-only TLS material. Only ca.der belongs in the verification build.")


def serve(app, folder: Path):
    import uvicorn

    uvicorn.run(
        app,
        host="127.0.0.1",
        port=LOCAL_PORT,
        access_log=False,
        proxy_headers=False,
        ssl_certfile=str(folder / "server.pem"),
        ssl_keyfile=str(folder / "private-key.pem"),
        log_level="warning",
        timeout_graceful_shutdown=4,
    )


def check_package(folder: Path, desktop: Path):
    if desktop.name != "FACTOR Desktop.exe":
        raise ValueError("Expected local FACTOR Desktop.exe")
    manifest = json.loads((desktop.parent / "build-manifest.json").read_text(encoding="utf8"))
    if (
        manifest.get("schema") != 2
        or manifest.get("track") != "cloud"
        or manifest.get("factorLocal") is not True
        or manifest.get("kind") != "release"
        or manifest.get("localChatRootSha256")
        != hashlib.sha256((folder / "ca.der").read_bytes()).hexdigest()
        or manifest.get("outputs")
        != {desktop.name: hashlib.sha256(desktop.read_bytes()).hexdigest()}
    ):
        raise ValueError("Local desktop or TLS root does not match the build manifest")


async def check_local(folder: Path):
    # This negative control uses neither a password nor a model request.
    import httpx
    from common_chat import PATH

    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.load_verify_locations(cadata=(folder / "ca.der").read_bytes())
    async with httpx.AsyncClient(
        verify=context, trust_env=False, follow_redirects=False
    ) as transport:
        response = await transport.post(
            "https://127.0.0.1:41793" + PATH, headers={"Authorization": "Bearer x"}, json={}
        )
    if (
        response.status_code != 401
        or response.json() != {"error": "request_rejected"}
        or "no-store" not in response.headers.get("cache-control", "")
    ):
        raise ValueError("Unexpected response from local FACTOR chat")


async def run_local(app, folder: Path, desktop: Path, *, check_only: bool):
    import uvicorn

    check_package(folder, desktop)
    config = uvicorn.Config(
        app,
        host="127.0.0.1",
        port=LOCAL_PORT,
        access_log=False,
        proxy_headers=False,
        log_config=None,
        log_level="warning",
        ssl_certfile=str(folder / "server.pem"),
        ssl_keyfile=str(folder / "private-key.pem"),
        timeout_graceful_shutdown=4,
    )
    server = uvicorn.Server(config)
    service = asyncio.create_task(server.serve())
    try:
        for _ in range(200):
            if service.done():
                await service
                raise RuntimeError("Local service failed to start")
            if server.started:
                break
            await asyncio.sleep(0.05)
        else:
            raise TimeoutError("Local service failed to start")
        await check_local(folder)
        if check_only:
            print("PASS local EXE digest, pinned TLS, 127.0.0.1 and rejected unauthenticated chat")
            return
        # The server's environment and credential files do not cross into the
        # desktop. A single private child owns the lifetime of this local run.
        clean = {
            k: v
            for k, v in os.environ.items()
            if not k.upper().startswith(
                (
                    "ANTHROPIC_",
                    "LOCAL_ANTHROPIC_",
                    "SUPABASE_",
                    "FACTOR_",
                    "REPORT_",
                    "OPENAI_",
                    "AWS_",
                    "VITE_",
                    "WEBVIEW2_",
                    "LANGCHAIN_",
                    "LANGSMITH_",
                    "CLAUDE_",
                    "OTEL_",
                )
            )
        }
        app_process = await asyncio.create_subprocess_exec(
            str(desktop), cwd=desktop.parent, env=clean
        )
        await app_process.wait()
    finally:
        server.should_exit = True
        await service


def task_settings(path, url, server, *, check=False):
    """Optional local-only file. A server key is never taken from the public client file."""
    from dotenv import dotenv_values
    from task_sync import configured

    try:
        if not path.is_file():
            raise ValueError()
        values = dotenv_values(path, interpolate=False)
        config = {
            k: values[k]
            for k in (
                "FACTOR_TASK_SYNC_BACKEND",
                "FACTOR_TASK_SUPABASE_KEY",
                "FACTOR_TASK_SYNC_SPACE",
                "FACTOR_TASK_SYNC_KEY",
                "FACTOR_TASK_SYNC_REPORTS",
                "FACTOR_TASK_SYNC_DB",
            )
            if k in values
        }
        if config.get("FACTOR_TASK_SYNC_BACKEND") != "supabase":
            raise ValueError()
        if values.get("FACTOR_TASK_USE_SERVER_ENV") == "1":
            # Only an explicit opt-in to the same project's existing backend
            # credentials. No service key is copied to the local task file.
            if (
                config.get("FACTOR_TASK_SUPABASE_KEY")
                or server.get("SUPABASE_URL", "").rstrip("/") != url
            ):
                raise ValueError()
            config["FACTOR_TASK_SUPABASE_KEY"] = server.get("SUPABASE_KEY", "")
        if check:
            tasks = configured(url, settings=config)
            if tasks is None:
                raise ValueError()
            try:
                if not tasks.health():
                    raise ValueError()
            finally:
                tasks.close()
            print("PASS Supabase task RPC v1, project and key check")
        return config
    except (AttributeError, ValueError, TypeError, OSError):
        if check:
            raise ValueError("Check the task configuration and the Supabase RPC") from None
        # A missing file after setup must not break general chat or silently
        # select another deployment based on the surrounding environment.
        return {"FACTOR_TASK_SYNC_BACKEND": "off"}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=("prepare", "serve", "run", "check"))
    parser.add_argument("--tls", required=True, type=Path)
    parser.add_argument("--desktop", type=Path)
    parser.add_argument("--public-env", type=Path)
    parser.add_argument("--model-env", type=Path)
    parser.add_argument("--task-env", type=Path, help="Optional private Supabase schedule settings")
    args = parser.parse_args()
    if args.action == "prepare":
        prepare(args.tls)
        return
    # The local fixture uses explicit file paths and the server mode reads
    # ANTHROPIC_API_KEY. Never inherit an unrelated developer tracing setup.
    for name in list(os.environ):
        if name.startswith(("LANGCHAIN_", "LANGSMITH_", "CLAUDE_", "OTEL_", "LOCAL_ANTHROPIC_")) or (
            name.startswith("ANTHROPIC_") and (name != "ANTHROPIC_API_KEY" or args.model_env)
        ):
            del os.environ[name]
    from common_chat import build, from_environment

    if args.public_env and args.model_env:
        from dotenv import dotenv_values

        client = dotenv_values(args.public_env, interpolate=False)
        model = dotenv_values(args.model_env, interpolate=False, encoding="utf-8-sig")
        selected = local_model_key(model)
        for name in ("ANTHROPIC_API_KEY", "LOCAL_ANTHROPIC_API_KEY"):
            model.pop(name, None)
        url = client.get("VITE_SUPABASE_URL", "").rstrip("/")
        tasks = (
            task_settings(args.task_env, url, model, check=args.action == "check")
            if args.task_env
            else None
        )
        app = build(
            url,
            client.get("VITE_SUPABASE_PUBLISHABLE_KEY") or client.get("VITE_SUPABASE_ANON_KEY", ""),
            selected,
            local_model_name(model),
            task_settings=tasks,
        )
        del client, model, selected
    elif not args.public_env and not args.model_env and not args.task_env:
        app = from_environment()
    else:
        parser.error("Supply both environment paths or use the server process environment")
    if args.action in ("run", "check"):
        if not args.desktop:
            parser.error("--desktop requires the local app path")
        asyncio.run(
            run_local(
                app, args.tls.resolve(), args.desktop.resolve(), check_only=args.action == "check"
            )
        )
    else:
        serve(app, args.tls)


if __name__ == "__main__":
    if sys.stderr is None and sys.platform == "win32":
        # The optional pythonw shortcut must never show raw server exceptions.
        try:
            main()
        except (Exception, SystemExit):
            import ctypes

            ctypes.windll.user32.MessageBoxW(
                None,
                "로컬 검증용 채팅 서버를 시작하지 못했습니다. 이미 실행 중인 앱, 인증서 만료일과 검증 폴더를 확인하세요.",
                "FACTOR Desktop",
                0x10,
            )
            raise SystemExit(1) from None
    else:
        main()
