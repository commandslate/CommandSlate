import styles from "./Switch.module.scss";

/** An on or off setting. */
export function Switch(props: { on: boolean; label: string; onChange: (on: boolean) => void; disabled?: boolean; "data-setting"?: string }) {
  return (
    <button
      className={styles.switch}
      role="switch"
      aria-checked={props.on}
      aria-label={props.label}
      disabled={props.disabled}
      data-setting={props["data-setting"]}
      onClick={() => props.onChange(!props.on)}
    >
      <span className={styles.knob} />
    </button>
  );
}
