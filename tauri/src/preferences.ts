import { computed, ref, watch } from "vue";

export const chatSizes = [
  { id: "normal", label: "기본", pixels: 15.5 },
  { id: "large", label: "크게", pixels: 17 },
  { id: "larger", label: "더 크게", pixels: 19 },
] as const;
export const chatAccents = [
  { id: "ink", label: "기본", color: "#1c1c1f" },
  { id: "blue", label: "파랑", color: "#2156bd" },
  { id: "green", label: "초록", color: "#106553" },
] as const;
export type Preferences = {
  size: (typeof chatSizes)[number]["id"];
  accent: (typeof chatAccents)[number]["id"];
  typing: boolean;
  showTitle: boolean;
};

// The only persisted fields are presentation choices. Never copy account,
// question, task or plugin data into the workspace preferences.
export function preferencesOf(value?: unknown): Preferences {
  const v = (
    value && typeof value === "object" ? value : {}
  ) as Partial<Preferences>;
  return {
    size: chatSizes.find((entry) => entry.id === v.size)?.id ?? "normal",
    accent: chatAccents.find((entry) => entry.id === v.accent)?.id ?? "ink",
    typing: v.typing !== false,
    showTitle: v.showTitle !== false,
  };
}

export function usePreferences(identifier: () => string | undefined) {
  const model = ref(preferencesOf());
  const unsaved = ref(false);
  const key = computed(() =>
    identifier() ? identifier() + ".display.v1" : "",
  );
  const changed = computed(() => {
    const p = model.value;
    return (
      p.size !== "normal" || p.accent !== "ink" || !p.typing || !p.showTitle
    );
  });
  const style = computed(() => ({
    "--chat-size":
      (chatSizes.find((item) => item.id === model.value.size) ?? chatSizes[0])
        .pixels + "px",
    "--chat-accent": (
      chatAccents.find((item) => item.id === model.value.accent) ??
      chatAccents[0]
    ).color,
  }));
  watch(
    key,
    (name) => {
      unsaved.value = false;
      model.value = preferencesOf();
      if (!name) return;
      try {
        const raw = localStorage.getItem(name);
        if (raw) model.value = preferencesOf(JSON.parse(raw));
      } catch {
        unsaved.value = true;
      }
    },
    { immediate: true, flush: "sync" },
  );

  function update(patch: Partial<Preferences>) {
    model.value = preferencesOf({ ...model.value, ...patch });
    unsaved.value = !key.value;
    if (!key.value) return;
    try {
      if (changed.value)
        localStorage.setItem(key.value, JSON.stringify(model.value));
      else localStorage.removeItem(key.value);
    } catch {
      unsaved.value = true;
    }
  }
  return {
    model,
    style,
    unsaved,
    changed,
    update,
    reset: () => update(preferencesOf()),
  };
}
