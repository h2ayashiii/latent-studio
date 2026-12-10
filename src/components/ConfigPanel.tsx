import { useState } from "react";
import {
  ADDON_LABELS,
  createStepModule,
  newId,
  randomSeed,
  SIZE_PRESETS,
  STEP_MODULE_LABELS,
  WORKFLOWS,
} from "../defaults";
import { ensureOption, type OptionLists } from "../lib/optionLists";
import type {
  AddonType,
  GenerationParams,
  ProjectKind,
  StepModule,
  StepModuleType,
} from "../types";
import { Card, FieldRow, IconButton, Menu, NumberBox, Panel, Select, Slider, Toggle } from "./Controls";
import { Icon } from "./Icon";
import { InputImageCard } from "./InputImageCard";

interface Props {
  kind: ProjectKind;
  params: GenerationParams;
  lists: OptionLists;
  onChange: (patch: Partial<GenerationParams>) => void;
  /** Opens the model browser on checkpoints */
  onSearchModels?: () => void;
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
        <BatchCard params={params} onChange={onChange} />
      </div>
    </Panel>
  );
}

function ModelCard({ params, lists, onChange, onSearchModels }: Omit<Props, "kind">) {
  const [showSettings, setShowSettings] = useState(false);
  return (
    <Card>
      <div className="model-row">
        <label>Model</label>
        <Select
          value={params.model}
          options={ensureOption(lists.models, params.model)}
          placeholder=""
          onChange={(model) => onChange({ model })}
        />
        <IconButton icon="search" title="Browse models" onClick={onSearchModels} />
        <IconButton
          icon="settings"
          title="Model settings"
          active={showSettings}
          onClick={() => setShowSettings((v) => !v)}
        />
      </div>
      {showSettings && (
        <div className="model-settings">
          <FieldRow label="VAE">
            <Select
              value={params.vae}
              options={ensureOption(lists.vaes, params.vae)}
              onChange={(vae) => onChange({ vae })}
            />
          </FieldRow>
          <FieldRow label="CLIP Skip">
            <NumberBox value={params.clipSkip} min={1} max={12} onChange={(clipSkip) => onChange({ clipSkip })} />
          </FieldRow>
        </div>
      )}
      <div className="model-row">
        <label>Workflow</label>
        <Select value={params.workflow} options={WORKFLOWS} onChange={(workflow) => onChange({ workflow })} />
        <IconButton icon="wand" title="Apply recommended settings for the model (planned)" disabled />
      </div>
    </Card>
  );
}

function SamplerCard({ kind, params, lists, onChange }: Props) {
  const usedAddons = new Set(params.addons.map((a) => a.type));
  const [editAddons, setEditAddons] = useState(false);

  const addAddon = (type: AddonType) =>
    onChange({ addons: [...params.addons, { id: newId("addon"), type, enabled: true }] });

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
        items={SIZE_PRESETS.map((p) => ({
          label: `${p.width} × ${p.height}`,
          hint: p.group,
          onSelect: () => onChange({ width: p.width, height: p.height }),
        }))}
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
            items={(Object.keys(ADDON_LABELS) as AddonType[]).map((type) => ({
              label: ADDON_LABELS[type],
              disabled: usedAddons.has(type),
              onSelect: () => addAddon(type),
            }))}
          />
        </div>
      </div>
      {params.addons.map((addon) => (
        <div key={addon.id} className="addon-row">
          <Toggle
            checked={addon.enabled}
            onChange={(enabled) =>
              onChange({ addons: params.addons.map((a) => (a.id === addon.id ? { ...a, enabled } : a)) })
            }
          />
          <span>{ADDON_LABELS[addon.type]}</span>
          <span className="muted small">settings: planned</span>
          {editAddons && (
            <IconButton
              icon="trash"
              title="Remove"
              onClick={() => onChange({ addons: params.addons.filter((a) => a.id !== addon.id) })}
            />
          )}
        </div>
      ))}
    </Card>
  );
}

function StepsSection({ params, lists, onChange }: Omit<Props, "kind">) {
  const [editing, setEditing] = useState(false);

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
            items={(Object.keys(STEP_MODULE_LABELS) as StepModuleType[]).map((type) => ({
              label: STEP_MODULE_LABELS[type],
              onSelect: () => onChange({ modules: [...params.modules, createStepModule(type)] }),
            }))}
          />
        </div>
      </div>

      {params.modules.map((module, index) => (
        <Card key={module.id} className="module-card">
          <div className="module-header">
            <Toggle checked={module.enabled} onChange={(enabled) => update(module.id, { enabled })} />
            <span className="module-title">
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
          {module.expanded && !editing && <ModuleSettings module={module} lists={lists} update={(p) => update(module.id, p)} />}
        </Card>
      ))}
    </div>
  );
}

function ModuleSettings({
  module,
  lists,
  update,
}: {
  module: StepModule;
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
  if (module.type === "upscaler") {
    const s = module.upscaler;
    const set = (patch: Partial<typeof s>) => update({ upscaler: { ...s, ...patch } });
    return (
      <div className="form-grid module-body">
        <FieldRow label="Model">
          <Select
            value={s.model}
            options={ensureOption(lists.upscaleModels, s.model)}
            onChange={(model) => set({ model })}
          />
        </FieldRow>
        <FieldRow label="Scale">
          <NumberBox value={s.scale} min={1} max={4} step={0.5} decimals={1} onChange={(scale) => set({ scale })} />
        </FieldRow>
      </div>
    );
  }
  return <div className="module-body muted small">Settings for this step are planned.</div>;
}

function SeedCard({ params, onChange }: Pick<Props, "params" | "onChange">) {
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
      </div>
      <label className="checkbox-row">
        <input
          type="checkbox"
          checked={params.randomizeSeed}
          onChange={(e) => onChange({ randomizeSeed: e.target.checked })}
        />
        Randomize after each generation
      </label>
    </Card>
  );
}

function BatchCard({ params, onChange }: Pick<Props, "params" | "onChange">) {
  return (
    <Card>
      <div className="batch-row">
        <div className="size-field">
          <label title="Images generated at once in one run">
            Batch Size <Icon name="grid" size={13} />
          </label>
          <NumberBox value={params.batchSize} min={1} max={16} onChange={(batchSize) => onChange({ batchSize })} />
        </div>
        <div className="size-field">
          <label title="Runs queued one after another">
            Batches <Icon name="image" size={13} />
          </label>
          <NumberBox value={params.batches} min={1} max={100} onChange={(batches) => onChange({ batches })} />
        </div>
      </div>
    </Card>
  );
}
