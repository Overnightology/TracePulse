import { useEffect, useState } from "react";
import { api } from "../../api/client";
import type { LlmPreset, LlmSettingsView } from "../../api/types";
import { Button } from "../../design/components/Button";
import { Card } from "../../design/components/Card";
import { Field } from "../../design/components/Field";
import { useAsync } from "../../lib/useAsync";

type Draft = {
  preset: string;
  provider: "anthropic" | "openai_compatible";
  base_url: string;
  model: string;
  api_key: string; // blank means "keep whatever is stored"
};

function presetFor(settings: LlmSettingsView): string {
  const match = settings.presets.find(
    (p) => p.provider === settings.provider && (p.base_url ?? "") === (settings.base_url ?? "")
  );
  return match?.id ?? (settings.provider === "anthropic" ? "anthropic" : "custom");
}

export function ModelSettingsPage() {
  const { data, error, loading } = useAsync(() => api.getLlmSettings(), []);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saved, setSaved] = useState<LlmSettingsView | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!data) return;
    setDraft({
      preset: presetFor(data),
      provider: data.provider,
      base_url: data.base_url ?? "",
      model: data.model ?? "",
      api_key: "",
    });
  }, [data]);

  const settings = saved ?? data;
  const presets: LlmPreset[] = settings?.presets ?? [];
  const chosen = presets.find((p) => p.id === draft?.preset);

  const pickPreset = (id: string) => {
    const preset = presets.find((p) => p.id === id);
    if (!preset || !draft) return;
    setDraft({
      ...draft,
      preset: id,
      provider: preset.provider,
      base_url: preset.base_url ?? "",
      model: preset.example_model || draft.model,
    });
  };

  const save = () => {
    if (!draft) return;
    setSaving(true);
    setSaveError(null);
    api
      .saveLlmSettings({
        provider: draft.provider,
        base_url: draft.base_url,
        model: draft.model,
        // Omitted when blank, so a saved key survives an edit to the model name
        ...(draft.api_key ? { api_key: draft.api_key } : {}),
      })
      .then(
        (next) => {
          setSaved(next);
          setDraft({ ...draft, api_key: "" });
          setSaving(false);
        },
        (e: Error) => {
          setSaveError(e.message);
          setSaving(false);
        }
      );
  };

  const clearKey = () => {
    if (!draft) return;
    setSaving(true);
    setSaveError(null);
    api.saveLlmSettings({ provider: draft.provider, base_url: draft.base_url, model: draft.model, api_key: "" }).then(
      (next) => {
        setSaved(next);
        setSaving(false);
      },
      (e: Error) => {
        setSaveError(e.message);
        setSaving(false);
      }
    );
  };

  return (
    <>
      <header className="tp-page-head">
        <h1>Model</h1>
      </header>
      {loading && <p className="tp-muted">Loading…</p>}
      {error && <p className="tp-error">{error.message}</p>}

      {draft && settings && (
        <Card title="Assessment model" help="modelChoice">
          <div className="tp-form">
            <Field label="Provider" htmlFor="llm-preset" help="modelChoice">
              <select
                id="llm-preset"
                className="tp-select"
                value={draft.preset}
                onChange={(e) => pickPreset(e.target.value)}
              >
                {presets.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </Field>

            {chosen?.note && <p className="tp-muted">{chosen.note}</p>}

            {draft.provider === "openai_compatible" && (
              <Field label="Base URL" htmlFor="llm-base-url">
                <input
                  id="llm-base-url"
                  className="tp-input"
                  value={draft.base_url}
                  placeholder="https://openrouter.ai/api/v1"
                  onChange={(e) => setDraft({ ...draft, base_url: e.target.value, preset: "custom" })}
                />
              </Field>
            )}

            <Field label="Model" htmlFor="llm-model">
              <input
                id="llm-model"
                className="tp-input"
                value={draft.model}
                placeholder={chosen?.example_model || "model name"}
                onChange={(e) => setDraft({ ...draft, model: e.target.value })}
              />
            </Field>

            <Field
              label="API key"
              htmlFor="llm-key"
              help="modelKey"
              status={
                settings.api_key_set
                  ? { tone: "ok", text: "A key is stored" }
                  : { tone: "muted", text: "No key stored" }
              }
            >
              <input
                id="llm-key"
                className="tp-input"
                type="password"
                autoComplete="off"
                value={draft.api_key}
                placeholder={settings.api_key_set ? "••••••••  (unchanged)" : "paste the key"}
                onChange={(e) => setDraft({ ...draft, api_key: e.target.value })}
              />
            </Field>

            <div className="tp-row">
              <Button onClick={save} disabled={saving}>
                {saving ? "Saving…" : "Save"}
              </Button>
              {settings.api_key_set && (
                <Button variant="ghost" onClick={clearKey} disabled={saving}>
                  Forget the key
                </Button>
              )}
            </div>
            {saveError && <p className="tp-error">{saveError}</p>}
            {saved && !saveError && <p className="tp-muted">Saved</p>}
            {settings.from_environment && !saved && <p className="tp-muted">Set in the environment</p>}
          </div>
        </Card>
      )}
    </>
  );
}
