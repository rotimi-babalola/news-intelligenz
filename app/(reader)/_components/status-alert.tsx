import Link from "next/link";
import styles from "../reader.module.css";

export type AlertAction =
  | { kind: "link"; href: string; label: string }
  | { kind: "retry"; label: string; onRetry: () => void; disabled: boolean };

export type StatusNotice = {
  message: string;
  role: "alert" | "status";
  action?: AlertAction;
};

export function StatusAlert({ notice }: { notice: StatusNotice }) {
  const { message, role, action } = notice;
  return (
    <div className={styles.error} role={role}>
      <span>{message}</span>
      {action?.kind === "link" ? (
        <Link className={styles.retryLink} href={action.href}>
          {action.label}
        </Link>
      ) : action?.kind === "retry" ? (
        <button
          className={styles.retry}
          type="button"
          onClick={action.onRetry}
          disabled={action.disabled}
        >
          {action.label}
        </button>
      ) : null}
    </div>
  );
}
