import type { ReactNode } from 'react';

/** Campo del panel con su etiqueta. */
export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="field">
      <span className="field-label">{label}</span>
      {children}
    </div>
  );
}

/** Número que se aplica al salir del campo o con Intro, recortado a [min, max]. */
export function NumberInput({ value, min, max, step, onCommit }: { value: number; min: number; max: number; step: number; onCommit: (v: number) => void }) {
  return (
    <input
      className="input"
      type="number"
      key={value}
      defaultValue={Math.round(value * 100) / 100}
      min={min}
      max={max}
      step={step}
      onBlur={(e) => {
        const v = Number(e.target.value);
        if (Number.isFinite(v) && v !== value) onCommit(Math.min(max, Math.max(min, v)));
      }}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
    />
  );
}
