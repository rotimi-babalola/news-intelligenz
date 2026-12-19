import Link from "next/link";
import type { AskMessages } from "../../../src/i18n";
import type { AskReadingMode } from "../../../src/reader/source-context";
import styles from "./ask.module.css";

type ModeSwitcherProps = {
  mode: AskReadingMode;
  simpleHref: string;
  detailedHref: string;
  messages: AskMessages;
};

// Zero-JS segmented reading-mode switcher matching the EN | DE pill grammar.
// Rendered near the top of the /ask reading area whenever proceedings matched.
export function ModeSwitcher({
  mode,
  simpleHref,
  detailedHref,
  messages,
}: ModeSwitcherProps) {
  return (
    <div className={styles.modeBar}>
      <div
        className={`${styles.pillGroup} ${styles.modeGroup}`}
        role="group"
        aria-label={messages.mode.label}
      >
        <Link
          className={`${styles.pill} ${styles.modePill}`}
          href={simpleHref}
          aria-current={mode === "simple" ? "true" : undefined}
        >
          {messages.mode.simple}
        </Link>
        <Link
          className={`${styles.pill} ${styles.modePill}`}
          href={detailedHref}
          aria-current={mode === "detailed" ? "true" : undefined}
        >
          {messages.mode.detailed}
        </Link>
      </div>
    </div>
  );
}
