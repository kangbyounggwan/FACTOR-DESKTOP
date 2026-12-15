"""Temporary, loopback-only test issuer and the unmodified fb46f7d MCP server.
No real data, certificate installation, deployed configuration or application keys.
"""
import base64
from datetime import datetime, timedelta, timezone
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import secrets
import socket
import sys
import tempfile
import threading
import time
from urllib.parse import parse_qs, urlencode

import jwt
import uvicorn
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID
from starlette.applications import Starlette
from starlette.responses import JSONResponse, RedirectResponse
from starlette.routing import Route

root = Path(os.environ["FACTOR_SEOHAN_MCP_ROOT"]).resolve(strict=True)
sums = (root / "SHA256SUMS").read_bytes()
assert hashlib.sha256(sums).hexdigest() == "6c9eaaa3f49acff1611b5ffe2e8f70b928addf8a938933ae8cea64cca0c2c63e"
for item in sums.decode().splitlines():
    digest, name = item.split("  ", 1)
    assert hashlib.sha256((root / name).read_bytes()).hexdigest() == digest, name
sys.path.insert(0, str(root))
from app.seohan_mcp.server import PATH, SCOPES, SeohanVerifier, build_server

def key():
    return rsa.generate_private_key(public_exponent=65537, key_size=2048)

def tls(folder):
    ca_key, server_key = key(), key()
    now = datetime.now(timezone.utc)
    ca_name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "FACTOR ephemeral test root")])
    def base(public, name):
        return (x509.CertificateBuilder().subject_name(name).issuer_name(ca_name)
                .public_key(public).serial_number(x509.random_serial_number())
                .not_valid_before(now - timedelta(minutes=5)).not_valid_after(now + timedelta(hours=1)))
    ca = (base(ca_key.public_key(), ca_name)
          .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
          .sign(ca_key, hashes.SHA256()))
    localhost = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "127.0.0.1")])
    leaf = (base(server_key.public_key(), localhost)
            .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
            .add_extension(x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address("127.0.0.1"))]), False)
            .add_extension(x509.ExtendedKeyUsage([x509.oid.ExtendedKeyUsageOID.SERVER_AUTH]), False)
            .sign(ca_key, hashes.SHA256()))
    (folder / "cert.pem").write_bytes(leaf.public_bytes(serialization.Encoding.PEM))
    (folder / "key.pem").write_bytes(server_key.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
    return ca.public_bytes(serialization.Encoding.PEM).decode()

def local():
    listener = socket.socket()
    listener.bind(("127.0.0.1", 0))
    return listener

def origin(sock):
    return "https://127.0.0.1:" + str(sock.getsockname()[1])

def reply(**data):
    print(json.dumps(data), flush=True)

def run(folder):
    ca = tls(folder)
    with local() as mcp_sock, local() as login_sock, local() as callback:
        port = callback.getsockname()[1]
        redirect = f"http://127.0.0.1:{port}/factor/seohan/callback"
        issuer, endpoint = origin(login_sock), origin(mcp_sock) + PATH
        token_key = key()
        public = token_key.public_key().public_bytes(
            serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo)
        verifier = SeohanVerifier(public_key=public.decode(), issuer=issuer,
                                  audience=endpoint, algorithm="RS256", required_scopes=SCOPES)
        grants, snapshots = folder / "grants.json", folder / "snapshots.json"
        metrics = ["process_defect_ppm", "shipment_amount", "ncr_by_status"]
        records = [dict(organization_id="demo", subject="synthetic-user", employee_key="synthetic-employee",
                        client_id="qa_client", active=True, version=1, valid_until=int(time.time()) + 600,
                        allowed={"A":metrics})]
        grants.write_text(json.dumps(records), encoding="utf-8")
        rows = []
        for month, qty, bad, amt, ncr in [("2025-11",10000,8,"256.25",6),("2025-10",20000,10,"250.5",8)]:
            common = dict(organization_id="demo", scope_ref="A", month=month,
                          as_of="2025-12-01T00:00:00+09:00", status="closed")
            rows.extend([
                dict(common, metric=metrics[0], counts={"input_qty":qty,"defect_qty":bad}),
                dict(common, metric=metrics[1], amount=amt),
                dict(common, metric=metrics[2], counts={"접수":ncr, "진행중":3, "반려":1, "완료":15}),
            ])
        snapshots.write_text(json.dumps(rows), encoding="utf-8")
        server = build_server(origin(mcp_sock), issuer, verifier, grants, snapshots)
        mcp = server.http_app(path=PATH, stateless_http=True, json_response=True)
        pending = {}
        stats = dict(pkce=0, consent=0, denied=0)
        mode = "normal"

        async def discovery(_):
            return JSONResponse(dict(issuer=issuer, authorization_endpoint=issuer+"/authorize",
                                     token_endpoint=issuer+"/token", code_challenge_methods_supported=["S256"]))

        async def authorize(request):
            q = request.query_params
            assert q["response_type"]=="code" and q["resource"]==endpoint and q["client_id"]=="qa_client"
            assert q["redirect_uri"]==redirect and q["code_challenge_method"]=="S256"
            assert len(q["state"])>=40 and set(q["scope"].split())==set(SCOPES)
            if mode=="deny":
                stats["denied"]+=1
                data={"state":q["state"],"error":"access_denied"}
            else:
                code=secrets.token_urlsafe(32)
                pending[code]=q["code_challenge"]
                stats["consent"]+=1
                data={"code":code, "state":q["state"], "iss":issuer}
            return RedirectResponse(redirect+"?"+urlencode(data), status_code=302)

        async def token(request):
            q = {k:v[0] for k,v in parse_qs((await request.body()).decode()).items()}
            assert q["grant_type"]=="authorization_code" and q["resource"]==endpoint
            assert q["redirect_uri"]==redirect and q["client_id"]=="qa_client" and "client_secret" not in q
            check=base64.urlsafe_b64encode(hashlib.sha256(q["code_verifier"].encode()).digest()).decode().rstrip("=")
            assert pending.pop(q["code"])==check
            stats["pkce"]+=1
            claims=dict(iss=issuer, aud=endpoint, sub="synthetic-user", org_id="demo", client_id="qa_client",
                        scope=" ".join(SCOPES), exp=int(time.time())+120)
            if mode=="wrong_audience":
                claims["aud"]="https://other.invalid"
            bearer=jwt.encode(claims, token_key, algorithm="RS256")
            return JSONResponse(dict(access_token=bearer, token_type="Bearer",scope=claims["scope"],expires_in=120))

        identity=Starlette(routes=[Route("/.well-known/oauth-authorization-server", discovery),
                                  Route("/authorize",authorize),Route("/token",token,methods=["POST"])])
        workers=[]
        try:
            for app,sock in [(identity,login_sock),(mcp,mcp_sock)]:
                service=uvicorn.Server(uvicorn.Config(app, access_log=False, log_level="error",ws="none",
                    ssl_certfile=str(folder/"cert.pem"),ssl_keyfile=str(folder/"key.pem")))
                worker=threading.Thread(target=service.run,kwargs={"sockets":[sock]},daemon=True)
                workers.append((service,worker))
                worker.start()
                for _ in range(150):
                    if service.started:
                        break
                    time.sleep(0.02)
                assert service.started
            callback.close()
            reply(issuer=issuer, endpoint=endpoint, port=port, ca=ca, files=len(sums.splitlines()))
            for line in sys.stdin:
                command=line.strip()
                if command=="quit":
                    break
                if command=="revoke":
                    grants.write_text("[]",encoding="utf-8")
                elif command in ("normal","deny","wrong_audience"):
                    mode=command
                else:
                    assert command=="stats"
                reply(**stats)
        finally:
            for service,worker in workers:
                service.should_exit=True
                worker.join(timeout=5)

if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="factor-seohan-qa-") as temp:
        run(Path(temp))
