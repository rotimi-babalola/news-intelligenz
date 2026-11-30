import styles from "../reader.module.css";

type StatusAlertProps = {
  message: string;
  retryLabel: string;
  onRetry: () => void;
  disabled: boolean;
};

export function StatusAlert({
  message,
  retryLabel,
  onRetry,
  disabled,
}: StatusAlertProps) {
  return (
    <div className={styles.error} role="alert">
      <span>{message}</span>
      <button
        className={styles.retry}
        type="button"
        onClick={onRetry}
        disabled={disabled}
      >
        {retryLabel}
      </button>
    </div>
  );
}
