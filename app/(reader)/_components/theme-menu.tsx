import { useEffect, useRef, useState } from "react";
import { THEMES, type Theme } from "../../../src/theme";
import styles from "../reader.module.css";

type ThemeMenuProps = {
  theme: Theme;
  label: string;
  labels: Record<Theme, string>;
  onChange: (theme: Theme) => void;
};

export function ThemeMenu({ theme, label, labels, onChange }: ThemeMenuProps) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  return (
    <div className={styles.menuWrap} ref={root}>
      <button
        ref={trigger}
        type="button"
        className={styles.iconButton}
        aria-label={label}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <svg aria-hidden="true" viewBox="0 0 20 20" width="18" height="18">
          <circle
            cx="10"
            cy="10"
            r="7.25"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
          />
          <path d="M10 2.75a7.25 7.25 0 0 0 0 14.5z" fill="currentColor" />
        </svg>
      </button>

      {open ? (
        <div className={styles.menu} role="group" aria-label={label}>
          {THEMES.map((option) => (
            <button
              key={option}
              type="button"
              className={styles.menuItem}
              aria-pressed={theme === option}
              autoFocus={theme === option}
              onClick={() => {
                onChange(option);
                setOpen(false);
                trigger.current?.focus();
              }}
            >
              {labels[option]}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
