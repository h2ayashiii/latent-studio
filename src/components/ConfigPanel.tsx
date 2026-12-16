import { useMemo, useState } from "react";
import {
  ADDON_LABELS,
  createAddon,
  createStepModule,
  inferClipType,
  LATENT_UPSCALE_METHODS,
  randomSeed,
  REPEATABLE_ADDONS,
  SIZE_PRESETS,
  STEP_MODULE_LABELS,
} from "../defaults";
import {
  loadUserSizePresets,
  saveUserSizePresets,
  type UserSizePreset,
} from "../lib/browserPrefs";
import { isAddonSupported, isAnimaWorkflow, isStepSupported } from "../lib/comfy/workflow";
import { combinedModelOptions, ensureOption, type OptionLists } from "../lib/optionLists";
import { OPTIONAL_NODES, type OptionalNode } from "../lib/comfy/nodes";
import type {
  Addon,
  AddonType,
  GenerationParams,
  LatentUpscaleMethod,
  ProjectKind,
  StepModule,
  StepModuleType,
} from "../types";
import { Card, FieldRow, IconButton, Menu, NumberBox, Panel, Select, Slider, Toggle } from "./Controls";
import { Icon } from "./Icon";
import { ImageDrop, InputImageCard } from "./InputImageCard";

interface Props {
  kind: ProjectKind;
  params: GenerationParams;
  lists: OptionLists;
  onChange: (patch: Partial<GenerationParams>) => void;
  /** Opens the model browser on the specified folder kind */
  onSearchModels?: (kind?: string) => void;
}

export function ConfigPanel({ kind, params, lists, onChange, onSearchModels }: Props) {
  return (
    <Panel title="Config" className="config-panel">
      <div className="config-scroll">
        <ModelCard params={params} lists={lists} onChange={onChange} onSearchModels={onSearchModels} />
        {kind === "imageToImage" && <InputImageCard params={params} onChange={onChange} />}
        <SamplerCard kind={kind} params={params} lists={lists} onChange={onChange} />
        <StepsSection params={params} lists={lists} onChange={onChange} />
        <SeedCard params={params} onChange={onChange} />
      </div>
    </Panel>
  );
}

function ModelCard({ params, lists, onChange, onSearchModels }: Omit<Props, "kind">) {
  const [showSettings, setShowSettings] = useState(false);
  const anima = isAnimaWorkflow(params.workflow);
  const selectValue = params.model ? `${anima ? "diffusion_models" : "checkpoints"}:${params.model}` : "";
  const combinedModels = useMemo(() => combinedModelOptions(lists), [lists]);
  const modelOptions = useMemo(() => ensureOption(combinedModels, selectValue), [combinedModels, selectValue]);
  const textEncoderOptions = useMemo(
    () => ensureOption(anima ? lists.animaTextEncoders : lists.textEncoders, params.textEncoder),
    [anima, lists.animaTextEncoders, lists.textEncoders, params.textEncoder],
  );
  const vaeOptions = useMemo(
    () => ensureOption(anima ? lists.animaVaes : lists.vaes, params.vae),
    [anima, lists.animaVaes, lists.vaes, params.vae],
  );

  const handleModelChange = (rawValue: string) => {
    if (rawValue.startsWith("diffusion_models:")) {
      const model = rawValue.slice("diffusion_models:".length);
      if (!anima) {
        const textEncoder =
          params.textEncoder && lists.animaTextEncoders.some((o) => o.value === params.textEncoder)
            ? params.textEncoder
            : "";
        const vae =
          params.vae && lists.animaVaes.some((o) => o.value === params.vae) && !/sdxl|vae-ft-mse/i.test(params.vae)
            ? params.vae
            : "";
        onChange({ workflow: "anima", model, textEncoder, vae, clipType: inferClipType(model, textEncoder) });
      } else {
        const wasAuto = params.clipType === inferClipType(params.model, params.textEncoder);
        onChange({ model, ...(wasAuto ? { clipType: inferClipType(model, params.textEncoder) } : {}) });
      }
      return;
    }
    const model = rawValue.startsWith("checkpoints:") ? rawValue.slice("checkpoints:".length) : rawValue;
    if (anima) {
      onChange({ workflow: "auto", model, textEncoder: "", vae: "", clipType: "stable_diffusion" });
    } else {
      onChange({ model });
    }
  };

  const handleTextEncoderChange = (textEncoder: string) => {
    if (anima && params.clipType === inferClipType(params.model, params.textEncoder)) {
      onChange({ textEncoder, clipType: inferClipType(params.model, textEncoder) });
    } else {
      onChange({ textEncoder });
    }
  };

  return (
    <Card>
      <div className="model-row">
        <label>Model</label>
        <Select
          value={selectValue}
          options={modelOptions}
          placeholder=""
          onChange={handleModelChange}
        />
        <IconButton
          icon="search"
          title={anima ? "Browse diffusion models" : "Browse models"}
          onClick={() => onSearchModels?.(anima ? "diffusion_models" : "checkpoints")}
        />
        <IconButton
          icon="settings"
          title="Model settings"
          active={showSettings}
          onClick={() => setShowSettings((v) => !v)}
        />
      </div>
      <div className="model-stack">
        <div className="model-stack-row">
          <label>Text Enc.</label>
          <Select
            value={params.textEncoder}
            options={textEncoderOptions}
            placeholder={anima ? "Select Text Encoder" : undefined}
            onChange={handleTextEncoderChange}
          />
          <IconButton
            icon="search"
            title="Browse text encoders"
            onClick={() => onSearchModels?.("text_encoders")}
          />
        </div>
        <div className="model-stack-row">
          <label>VAE</label>
          <Select
            value={params.vae}
            options={vaeOptions}
            placeholder={anima ? "Select VAE" : undefined}
            onChange={(vae) => onChange({ vae })}
          />
          <IconButton
            icon="search"
            title="Browse VAEs"
            onClick={() => onSearchModels?.("vae")}
          />
        </div>
      </div>
      {showSettings && (
        <div className="model-settings">
          {anima ? (
            <>
              <FieldRow label="Precision">
                <Select
                  value={params.weightDtype}
                  options={ensureOption(lists.weightDtypes, params.weightDtype)}
                  onChange={(weightDtype) => onChange({ weightDtype })}
                />
              </FieldRow>
              <FieldRow label="TE Type">
                <Select
                  value={params.clipType}
                  options={ensureOption(lists.clipTypes, params.clipType)}
                  onChange={(clipType) => onChange({ clipType })}
                />
              </FieldRow>
              <FieldRow label="TE Device">
                <Select
                  value={params.clipDevice}
                  options={ensureOption(lists.clipDevices, params.clipDevice)}
                  onChange={(clipDevice) => onChange({ clipDevice })}
                />
              </FieldRow>
            </>
          ) : (
            <>
              <FieldRow label="CLIP Skip">
                <NumberBox value={params.clipSkip} min={1} max={12} onChange={(clipSkip) => onChange({ clipSkip })} />
              </FieldRow>
              {params.textEncoder && (
                <>
                  <FieldRow label="TE Type">
                    <Select
                      value={params.clipType}
                      options={ensureOption(lists.clipTypes, params.clipType)}
                      onChange={(clipType) => onChange({ clipType })}
                    />
                  </FieldRow>
                  <FieldRow label="TE Device">
                    <Select
                      value={params.clipDevice}
                      options={ensureOption(lists.clipDevices, params.clipDevice)}
                      onChange={(clipDevice) => onChange({ clipDevice })}
                    />
                  </FieldRow>
                </>
              )}
            </>
          )}
        </div>
      )}
    </Card>
  );
}

function SamplerCard({ kind, params, lists, onChange }: Props) {
  const usedAddons = new Set(params.addons.map((a) => a.type));
  const [editAddons, setEditAddons] = useState(false);
  const [userPresets, setUserPresets] = useState<UserSizePreset[]>(() => loadUserSizePresets());

  const addAddon = (type: AddonType) => onChange({ addons: [...params.addons, createAddon(type)] });
  const updateAddon = (id: string, patch: Partial<Addon>) =>
    onChange({ addons: params.addons.map((a) => (a.id === id ? { ...a, ...patch } : a)) });

  const addUserPreset = (width: number, height: number) => {
    setUserPresets((prev) => {
      if (prev.some((p) => p.width === width && p.height === height)) return prev;
      const next = [...prev, { width, height }];
      saveUserSizePresets(next);
      return next;
    });
  };
  const removeUserPreset = (width: number, height: number) => {
    setUserPresets((prev) => {
      const next = prev.filter((p) => !(p.width === width && p.height === height));
      saveUserSizePresets(next);
      return next;
    });
  };
  const hasCurrentPreset =
    userPresets.some((p) => p.width === params.width && p.height === params.height) ||
    SIZE_PRESETS.some((p) => p.width === params.width && p.height === params.height);

  return (
    <Card>
      <div className="form-grid">
        <FieldRow label="Sampler">
          <Select
            value={params.sampler}
            options={ensureOption(lists.samplers, params.sampler)}
            onChange={(sampler) => onChange({ sampler })}
          />
        </FieldRow>
        <FieldRow label="Scheduler">
          <Select
            value={params.scheduler}
            options={ensureOption(lists.schedulers, params.scheduler)}
            onChange={(scheduler) => onChange({ scheduler })}
          />
        </FieldRow>
        <FieldRow label="Steps">
          <NumberBox value={params.steps} min={1} max={150} onChange={(steps) => onChange({ steps })} />
        </FieldRow>
        <FieldRow label="CFG Scale">
          <NumberBox
            value={params.cfg}
            min={0}
            max={30}
            step={0.5}
            decimals={2}
            onChange={(cfg) => onChange({ cfg })}
          />
        </FieldRow>
        {kind === "imageToImage" && (
          <FieldRow label="Denoise">
            <Slider value={params.denoise} min={0} max={1} step={0.01} onChange={(denoise) => onChange({ denoise })} />
          </FieldRow>
        )}
      </div>

      <div className="size-row">
        <div className="size-field">
          <label>Width</label>
          <NumberBox compact value={params.width} min={64} max={4096} step={8} onChange={(width) => onChange({ width })} />
        </div>
        <IconButton
          icon="swap"
          title="Swap width and height"
          onClick={() => onChange({ width: params.height, height: params.width })}
        />
        <div className="size-field">
          <label>Height</label>
          <NumberBox
            compact
            value={params.height}
            min={64}
            max={4096}
            step={8}
            onChange={(height) => onChange({ height })}
          />
        </div>
      </div>

      <Menu
        trigger={(open) => (
          <button type="button" className="wide-button" onClick={open}>
            <Icon name="grid" />
            Presets
          </button>
        )}
        items={[
          ...userPresets.map((p) => ({
            label: `${p.width} × ${p.height}`,
            hint: "User",
            onSelect: () => onChange({ width: p.width, height: p.height }),
            onRemove: () => removeUserPreset(p.width, p.height),
          })),
          ...SIZE_PRESETS.map((p) => ({
            label: `${p.width} × ${p.height}`,
            hint: p.group,
            onSelect: () => onChange({ width: p.width, height: p.height }),
          })),
          {
            label: `+ Add ${params.width} × ${params.height}`,
            hint: "User",
            divider: true,
            disabled: hasCurrentPreset,
            onSelect: () => addUserPreset(params.width, params.height),
          },
        ]}
      />

      <div className="section-header">
        <span>Addons</span>
        <div className="section-actions">
          <IconButton
            icon="pencil"
            title="Edit addons"
            active={editAddons}
            disabled={params.addons.length === 0}
            onClick={() => setEditAddons((v) => !v)}
          />
          <Menu
            align="right"
            trigger={(open) => <IconButton icon="plus" title="Add addon" onClick={open} />}
            items={(Object.keys(ADDON_LABELS) as AddonType[]).map((type) => {
              const supported = isAddonSupported(type, params.workflow);
              return {
                label: ADDON_LABELS[type],
                hint: supported ? undefined : "All-in-One (SD15 / SDXL)",
                disabled: !supported || (usedAddons.has(type) && !REPEATABLE_ADDONS.includes(type)),
                onSelect: () => addAddon(type),
              };
            })}
          />
        </div>
      </div>
      {params.addons.map((addon) => {
        const supported = isAddonSupported(addon.type, params.workflow);
        return (
          <div key={addon.id} className="addon-block">
            <div className="addon-row">
              <Toggle checked={addon.enabled} onChange={(enabled) => updateAddon(addon.id, { enabled })} />
              <span className={supported ? undefined : "muted"}>{ADDON_LABELS[addon.type]}</span>
              <span className="spacer" />
              {editAddons ? (
                <IconButton
                  icon="trash"
                  title="Remove"
                  onClick={() => onChange({ addons: params.addons.filter((a) => a.id !== addon.id) })}
                />
              ) : (
                <IconButton
                  icon={addon.expanded ? "chevronUp" : "chevronDown"}
                  title={addon.expanded ? "Collapse" : "Expand"}
                  onClick={() => updateAddon(addon.id, { expanded: !addon.expanded })}
                />
              )}
            </div>
            {!supported && addon.enabled && (
              <div className="addon-note warning">Not supported with Split (FLUX / Anima) models. Turn this off before generating.</div>
            )}
            {addon.expanded && !editAddons && (
              <AddonSettings addon={addon} lists={lists} update={(patch) => updateAddon(addon.id, patch)} />
            )}
          </div>
        );
      })}
    </Card>
  );
}

function StepsSection({ params, lists, onChange }: Omit<Props, "kind">) {
  const [editing, setEditing] = useState(false);
  const anima = isAnimaWorkflow(params.workflow);

  const update = (id: string, patch: Partial<StepModule>) =>
    onChange({ modules: params.modules.map((m) => (m.id === id ? { ...m, ...patch } : m)) });

  const move = (index: number, delta: -1 | 1) => {
    const next = [...params.modules];
    const [item] = next.splice(index, 1);
    next.splice(index + delta, 0, item);
    onChange({ modules: next });
  };

  return (
    <div className="steps-section">
      <div className="section-header outer">
        <span>Steps</span>
        <div className="section-actions">
          <IconButton icon="pencil" title="Edit steps" active={editing} onClick={() => setEditing((v) => !v)} />
          <Menu
            align="right"
            trigger={(open) => <IconButton icon="plus" title="Add step" onClick={open} />}
            items={(Object.keys(STEP_MODULE_LABELS) as StepModuleType[]).map((type) => {
              const supported = isStepSupported(type, params.workflow);
              return {
                label: STEP_MODULE_LABELS[type],
                hint: supported ? undefined : "All-in-One (SD15 / SDXL)",
                disabled: !supported,
                onSelect: () => onChange({ modules: [...params.modules, createStepModule(type)] }),
              };
            })}
          />
        </div>
      </div>

      {params.modules.map((module, index) => {
        const supported = isStepSupported(module.type, params.workflow);
        return (
          <Card key={module.id} className="module-card">
            <div className="module-header">
              <Toggle checked={module.enabled} onChange={(enabled) => update(module.id, { enabled })} />
              <span className={`module-title ${supported ? "" : "muted"}`}>
                {index + 1}.{STEP_MODULE_LABELS[module.type]}
              </span>
              {editing ? (
                <div className="section-actions">
                  <IconButton icon="arrowUp" title="Move up" disabled={index === 0} onClick={() => move(index, -1)} />
                  <IconButton
                    icon="arrowDown"
                    title="Move down"
                    disabled={index === params.modules.length - 1}
                    onClick={() => move(index, 1)}
                  />
                  <IconButton
                    icon="trash"
                    title="Remove"
                    onClick={() => onChange({ modules: params.modules.filter((m) => m.id !== module.id) })}
                  />
                </div>
              ) : (
                <IconButton
                  icon={module.expanded ? "chevronUp" : "chevronDown"}
                  title={module.expanded ? "Collapse" : "Expand"}
                  onClick={() => update(module.id, { expanded: !module.expanded })}
                />
              )}
            </div>
            {!supported && module.enabled && (
              <div className="addon-note warning">Not supported with Split (FLUX / Anima) models. Turn this off before generating.</div>
            )}
            {module.expanded && !editing && (
              <ModuleSettings module={module} anima={anima} lists={lists} update={(p) => update(module.id, p)} />
            )}
          </Card>
        );
      })}
    </div>
  );
}

function ModuleSettings({
  module,
  anima,
  lists,
  update,
}: {
  module: StepModule;
  anima: boolean;
  lists: OptionLists;
  update: (patch: Partial<StepModule>) => void;
}) {
  if (module.type === "hiresFix") {
    const s = module.hiresFix;
    const set = (patch: Partial<typeof s>) => update({ hiresFix: { ...s, ...patch } });
    return (
      <div className="form-grid module-body">
        <FieldRow label="Upscaler">
          <Select
            value={s.upscaler}
            options={ensureOption(lists.hiresUpscalers, s.upscaler)}
            onChange={(upscaler) => set({ upscaler })}
          />
        </FieldRow>
        {s.upscaler === "latent" && (
          <>
            <FieldRow label="Method">
              <Select
                value={s.latentMethod}
                options={LATENT_UPSCALE_METHODS}
                onChange={(latentMethod) => set({ latentMethod: latentMethod as LatentUpscaleMethod })}
              />
            </FieldRow>
            {anima && (
              <div className="addon-note warning">Latent upscaling degrades Split (FLUX / Anima) results; pick an upscale model instead.</div>
            )}
          </>
        )}
        <FieldRow label="Scale">
          <NumberBox value={s.scale} min={1} max={4} step={0.25} decimals={2} onChange={(scale) => set({ scale })} />
        </FieldRow>
        <FieldRow label="Steps">
          <NumberBox value={s.steps} min={1} max={150} onChange={(steps) => set({ steps })} />
        </FieldRow>
        <FieldRow label="Denoise">
          <Slider value={s.denoise} min={0} max={1} step={0.01} onChange={(denoise) => set({ denoise })} />
        </FieldRow>
      </div>
    );
  }
  if (module.type === "refiner") {
    const s = module.refiner;
    const set = (patch: Partial<typeof s>) => update({ refiner: { ...s, ...patch } });
    return (
      <div className="form-grid module-body">
        {anima && (
          <div className="addon-note warning">Refiner checkpoints are for All-in-One (SD15 / SDXL) only and cannot be used with Split (FLUX / Anima).</div>
        )}
        <FieldRow label="Model">
          <Select value={s.model} options={ensureOption(lists.models, s.model)} placeholder="" onChange={(model) => set({ model })} />
        </FieldRow>
        <FieldRow label="Switch at">
          <Slider value={s.switchAt} min={0.05} max={0.95} step={0.05} onChange={(switchAt) => set({ switchAt })} />
        </FieldRow>
        <div className="addon-note">
          The main model does the first part of the steps and the refiner the rest. As the first step it shares the
          sampler; after other steps it refines the result with denoise 1 − Switch at. LoRAs and addons apply to the main
          model only.
        </div>
      </div>
    );
  }
  if (module.type === "upscaler") {
    const s = module.upscaler;
    const set = (patch: Partial<typeof s>) => update({ upscaler: { ...s, ...patch } });
    return (
      <div className="form-grid module-body">
        <FieldRow label="Model">
          <Select
            value={s.model}
            options={ensureOption(lists.upscaleModels, s.model)}
            placeholder=""
            onChange={(model) => set({ model })}
          />
        </FieldRow>
        <FieldRow label="Scale">
          <NumberBox value={s.scale} min={1} max={4} step={0.5} decimals={1} onChange={(scale) => set({ scale })} />
        </FieldRow>
      </div>
    );
  }
  if (module.type === "faceDetailer") {
    const s = module.faceDetailer;
    const set = (patch: Partial<typeof s>) => update({ faceDetailer: { ...s, ...patch } });
    return (
      <div className="form-grid module-body">
        <MissingNodes lists={lists} nodes={["FaceDetailer", "UltralyticsDetectorProvider"]} />
        <FieldRow label="Detector">
          <Select value={s.detector} options={ensureOption(lists.detectors, s.detector)} placeholder="" onChange={(detector) => set({ detector })} />
        </FieldRow>
        <FieldRow label="SAM">
          <Select value={s.sam} options={ensureOption(lists.sams, s.sam)} onChange={(sam) => set({ sam })} />
        </FieldRow>
        <FieldRow label="Denoise">
          <Slider value={s.denoise} min={0.01} max={1} step={0.01} onChange={(denoise) => set({ denoise })} />
        </FieldRow>
        <FieldRow label="Steps">
          <NumberBox value={s.steps} min={1} max={150} onChange={(steps) => set({ steps })} />
        </FieldRow>
        <FieldRow label="Guide size">
          <NumberBox value={s.guideSize} min={64} max={4096} step={8} onChange={(guideSize) => set({ guideSize })} />
        </FieldRow>
        <FieldRow label="Max size">
          <NumberBox value={s.maxSize} min={64} max={4096} step={8} onChange={(maxSize) => set({ maxSize })} />
        </FieldRow>
        <FieldRow label="Threshold">
          <Slider value={s.threshold} min={0} max={1} step={0.01} onChange={(threshold) => set({ threshold })} />
        </FieldRow>
        <FieldRow label="Dilation">
          <NumberBox value={s.dilation} min={-512} max={512} onChange={(dilation) => set({ dilation })} />
        </FieldRow>
        <FieldRow label="Crop factor">
          <NumberBox value={s.cropFactor} min={1} max={10} step={0.1} decimals={1} onChange={(cropFactor) => set({ cropFactor })} />
        </FieldRow>
        <FieldRow label="Feather">
          <NumberBox value={s.feather} min={0} max={100} onChange={(feather) => set({ feather })} />
        </FieldRow>
        <FieldRow label="Cycles">
          <NumberBox value={s.cycles} min={1} max={10} onChange={(cycles) => set({ cycles })} />
        </FieldRow>
        <label className="field-label">Face prompt (empty: the main prompt)</label>
        <textarea
          className="text-input small-textarea"
          rows={2}
          value={s.prompt}
          spellCheck={false}
          onChange={(e) => set({ prompt: e.target.value })}
        />
      </div>
    );
  }
  return <div className="module-body muted small">Saves the image at this point as a separate file.</div>;
}

/** A note when ComfyUI lacks the custom nodes a setting needs */
function MissingNodes({ lists, nodes }: { lists: OptionLists; nodes: OptionalNode[] }) {
  const missing = lists.nodes ? nodes.filter((n) => !lists.nodes![n]) : [];
  if (missing.length === 0) return null;
  return (
    <div className="addon-note warning">
      This ComfyUI lacks {missing.map((n) => OPTIONAL_NODES[n]).join(", ")}. Run the backend setup again.
    </div>
  );
}

function AddonSettings({
  addon,
  lists,
  update,
}: {
  addon: Addon;
  lists: OptionLists;
  update: (patch: Partial<Addon>) => void;
}) {
  switch (addon.type) {
    case "freeU": {
      const s = addon.freeU;
      const set = (patch: Partial<typeof s>) => update({ freeU: { ...s, ...patch } });
      return (
        <div className="form-grid addon-body">
          {(["b1", "b2", "s1", "s2"] as const).map((k) => (
            <FieldRow key={k} label={k.toUpperCase()}>
              <NumberBox value={s[k]} min={0} max={10} step={0.01} decimals={2} onChange={(v) => set({ [k]: v })} />
            </FieldRow>
          ))}
          <div className="addon-note">SD 1.5: B1 1.5, B2 1.6, S1 0.9, S2 0.2. SDXL: B1 1.3, B2 1.4, S1 0.9, S2 0.2.</div>
        </div>
      );
    }
    case "rescaleCfg":
      return (
        <div className="form-grid addon-body">
          <FieldRow label="Multiplier">
            <Slider
              value={addon.rescaleCfg.multiplier}
              min={0}
              max={1}
              step={0.01}
              onChange={(multiplier) => update({ rescaleCfg: { multiplier } })}
            />
          </FieldRow>
          <div className="addon-note">For v-prediction models; lowers the over-saturation of a high CFG.</div>
        </div>
      );
    case "cfgZeroStar":
      return (
        <div className="form-grid addon-body">
          <div className="addon-note">
            Applies CFG-Zero* guidance scaling to stabilize CFG and improve prompt adherence.
          </div>
        </div>
      );
    case "kohyaDeepShrink": {
      const s = addon.kohyaDeepShrink;
      const set = (patch: Partial<typeof s>) => update({ kohyaDeepShrink: { ...s, ...patch } });
      return (
        <div className="form-grid addon-body">
          <FieldRow label="Block">
            <NumberBox value={s.blockNumber} min={1} max={32} onChange={(blockNumber) => set({ blockNumber })} />
          </FieldRow>
          <FieldRow label="Downscale">
            <NumberBox value={s.downscaleFactor} min={0.1} max={9} step={0.1} decimals={2} onChange={(downscaleFactor) => set({ downscaleFactor })} />
          </FieldRow>
          <FieldRow label="Start">
            <Slider value={s.startPercent} min={0} max={1} step={0.01} onChange={(startPercent) => set({ startPercent })} />
          </FieldRow>
          <FieldRow label="End">
            <Slider value={s.endPercent} min={0} max={1} step={0.01} onChange={(endPercent) => set({ endPercent })} />
          </FieldRow>
          <FieldRow label="After skip">
            <Toggle checked={s.downscaleAfterSkip} onChange={(downscaleAfterSkip) => set({ downscaleAfterSkip })} />
          </FieldRow>
          <FieldRow label="Down method">
            <Select
              value={s.downscaleMethod}
              options={LATENT_UPSCALE_METHODS}
              onChange={(downscaleMethod) => set({ downscaleMethod: downscaleMethod as LatentUpscaleMethod })}
            />
          </FieldRow>
          <FieldRow label="Up method">
            <Select
              value={s.upscaleMethod}
              options={LATENT_UPSCALE_METHODS}
              onChange={(upscaleMethod) => set({ upscaleMethod: upscaleMethod as LatentUpscaleMethod })}
            />
          </FieldRow>
          <div className="addon-note">
            Shrinks intermediate UNet blocks early in sampling to reduce duplicate subjects above 1024px (All-in-One: SD15 / SDXL).
          </div>
        </div>
      );
    }
    case "flowShift":
      return (
        <div className="form-grid addon-body">
          <FieldRow label="Shift">
            <NumberBox
              value={addon.flowShift.shift}
              min={0}
              max={20}
              step={0.05}
              decimals={2}
              onChange={(shift) => update({ flowShift: { shift } })}
            />
          </FieldRow>
          <div className="addon-note">Timestep shift for flow-matching models (ModelSamplingAuraFlow).</div>
        </div>
      );
    case "pag":
      return (
        <div className="form-grid addon-body">
          <FieldRow label="Scale">
            <NumberBox value={addon.pag.scale} min={0} max={100} step={0.1} decimals={2} onChange={(scale) => update({ pag: { scale } })} />
          </FieldRow>
        </div>
      );
    case "sag":
      return (
        <div className="form-grid addon-body">
          <FieldRow label="Scale">
            <NumberBox value={addon.sag.scale} min={-2} max={5} step={0.05} decimals={2} onChange={(scale) => update({ sag: { ...addon.sag, scale } })} />
          </FieldRow>
          <FieldRow label="Blur sigma">
            <NumberBox value={addon.sag.blurSigma} min={0} max={10} step={0.1} decimals={1} onChange={(blurSigma) => update({ sag: { ...addon.sag, blurSigma } })} />
          </FieldRow>
        </div>
      );
    case "controlNet": {
      const s = addon.controlNet;
      const set = (patch: Partial<typeof s>) => update({ controlNet: { ...s, ...patch } });
      const needsAux = s.preprocessor !== "none" && s.preprocessor !== "canny";
      return (
        <div className="form-grid addon-body">
          <FieldRow label="Model">
            <Select value={s.model} options={ensureOption(lists.controlNets, s.model)} placeholder="" onChange={(model) => set({ model })} />
          </FieldRow>
          <ImageDrop compact image={s.image} onChange={(image) => set({ image })} />
          <FieldRow label="Preprocess">
            <Select value={s.preprocessor} options={ensureOption(lists.preprocessors, s.preprocessor)} onChange={(preprocessor) => set({ preprocessor })} />
          </FieldRow>
          {needsAux && <MissingNodes lists={lists} nodes={["AIO_Preprocessor"]} />}
          {needsAux && (
            <FieldRow label="Resolution">
              <NumberBox value={s.resolution} min={64} max={2048} step={64} onChange={(resolution) => set({ resolution })} />
            </FieldRow>
          )}
          <FieldRow label="Strength">
            <Slider value={s.strength} min={0} max={2} step={0.01} onChange={(strength) => set({ strength })} />
          </FieldRow>
          <FieldRow label="Start">
            <Slider value={s.start} min={0} max={1} step={0.01} onChange={(start) => set({ start })} />
          </FieldRow>
          <FieldRow label="End">
            <Slider value={s.end} min={0} max={1} step={0.01} onChange={(end) => set({ end })} />
          </FieldRow>
        </div>
      );
    }
    case "ipAdapter": {
      const s = addon.ipAdapter;
      const set = (patch: Partial<typeof s>) => update({ ipAdapter: { ...s, ...patch } });
      return (
        <div className="form-grid addon-body">
          <MissingNodes lists={lists} nodes={["IPAdapterAdvanced"]} />
          <ImageDrop compact image={s.image} onChange={(image) => set({ image })} />
          <FieldRow label="Preset">
            <Select value={s.preset} options={ensureOption(lists.ipAdapterPresets, s.preset)} onChange={(preset) => set({ preset })} />
          </FieldRow>
          <FieldRow label="Weight">
            <Slider value={s.weight} min={-1} max={3} step={0.05} onChange={(weight) => set({ weight })} />
          </FieldRow>
          <FieldRow label="Weight type">
            <Select value={s.weightType} options={ensureOption(lists.ipAdapterWeightTypes, s.weightType)} onChange={(weightType) => set({ weightType })} />
          </FieldRow>
          <FieldRow label="Start">
            <Slider value={s.start} min={0} max={1} step={0.01} onChange={(start) => set({ start })} />
          </FieldRow>
          <FieldRow label="End">
            <Slider value={s.end} min={0} max={1} step={0.01} onChange={(end) => set({ end })} />
          </FieldRow>
          <div className="addon-note">The preset picks the IPAdapter and CLIP Vision files by name (ipadapter and clip_vision folders).</div>
        </div>
      );
    }
    case "layerDiffuse": {
      const s = addon.layerDiffuse;
      const set = (patch: Partial<typeof s>) => update({ layerDiffuse: { ...s, ...patch } });
      return (
        <div className="form-grid addon-body">
          <MissingNodes lists={lists} nodes={["LayeredDiffusionApply"]} />
          <FieldRow label="Model">
            <Select value={s.config} options={ensureOption(lists.layerDiffuseConfigs, s.config)} onChange={(config) => set({ config })} />
          </FieldRow>
          <FieldRow label="Weight">
            <Slider value={s.weight} min={-1} max={3} step={0.05} onChange={(weight) => set({ weight })} />
          </FieldRow>
          <div className="addon-note">Its model is downloaded from Hugging Face the first time it is used.</div>
        </div>
      );
    }
  }
}

function SeedCard({ params, onChange }: Pick<Props, "params" | "onChange">) {
  const locked = !params.randomizeSeed;
  return (
    <Card>
      <div className="seed-row">
        <label>Seed</label>
        <input
          className="text-input"
          value={params.seed}
          inputMode="numeric"
          onChange={(e) => {
            const n = Number(e.target.value.replace(/\D/g, ""));
            if (Number.isFinite(n)) onChange({ seed: n });
          }}
        />
        <IconButton icon="dice" title="New random seed" onClick={() => onChange({ seed: randomSeed() })} />
        <IconButton
          icon="lock"
          title={locked ? "Seed fixed (click to randomize each generation)" : "Fix seed (currently randomized each generation)"}
          active={locked}
          className="seed-lock-button"
          onClick={() => onChange({ randomizeSeed: locked })}
        />
      </div>
    </Card>
  );
}
