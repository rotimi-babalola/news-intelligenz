import Link from "next/link";
import styles from "../reader.module.css";

export type AlertAction = {
  href: string;
  label: string;
};

type StatusAlertProps = {
  message: string;
  retryLabel: string;
  onRetry: () => void;
  disabled: boolean;
  action?: AlertAction;
  showRetry?: boolean;
  role?: "alert" | "status";
};

export function StatusAlert({
  message,
  retryLabel,
  onRetry,
  disabled,
  action,
  showRetry = true,
  role = "alert",
}: StatusAlertProps) {
  return (
    <div className={styles.error} role={role}>
      <span>{message}</span>
      {action ? (
        <Link className={styles.retryLink} href={action.href}>
          {action.label}
        </Link>
      ) : showRetry ? (
        <button
          className={styles.retry}
          type="button"
          onClick={onRetry}
          disabled={disabled}
        >
          {retryLabel}
        </button>
      ) : null}
    </div>
  );
}
