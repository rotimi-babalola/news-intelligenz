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
};

export function StatusAlert({
  message,
  retryLabel,
  onRetry,
  disabled,
  action,
}: StatusAlertProps) {
  return (
    <div className={styles.error} role="alert">
      <span>{message}</span>
      {action ? (
        <Link className={styles.retryLink} href={action.href}>
          {action.label}
        </Link>
      ) : (
        <button
          className={styles.retry}
          type="button"
          onClick={onRetry}
          disabled={disabled}
        >
          {retryLabel}
        </button>
      )}
    </div>
  );
}
