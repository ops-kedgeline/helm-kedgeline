/** This browser's time zone. */
export const HERE = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const ZONES = [...new Set([HERE, "UTC", ...Intl.supportedValuesOf("timeZone")])].sort();

export function ZoneField({ value, onChange }: { value: string; onChange: (zone: string) => void }) {
  return (
    <label className="field">Timezone
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {!ZONES.includes(value) && <option>{value}</option>}
        {ZONES.map((zone) => <option key={zone}>{zone}</option>)}
      </select>
    </label>
  );
}
