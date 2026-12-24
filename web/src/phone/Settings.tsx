import type { PlacedPart } from "../editor/model";
import { PROP_LABEL, propApplies, PropField } from "../editor/PropField";
import { t } from "../i18n";
import { PART_BY_KIND } from "../parts";

/** What of a part is set once rather than operated: a resistor's value, an LED's colour. */
export function Settings({ part, open, onChange }: { part: PlacedPart; open?: boolean; onChange: (id: string, key: string, value: string) => void }) {
  const def = PART_BY_KIND[part.kind];
  const names = Object.keys(part.props).filter(
    (k) => !def.ranges?.[k] && propApplies(k, part.props) && (k === "ohms" || def.propOptions?.[k] || (PROP_LABEL[k] && typeof part.props[k] === "string")),
  );
  if (!names.length) return null;
  return (
    <details className="ranges settings" open={open || part.kind === "resistor" || part.kind === "led-5mm" || undefined}>
      <summary>{t("부품 값 바꾸기")}</summary>
      {names.map((k) => (
        <PropField key={k} name={k} value={part.props[k]} props={part.props} options={def.propOptions?.[k]} onChange={(v) => onChange(part.id, k, v)} />
      ))}
    </details>
  );
}
