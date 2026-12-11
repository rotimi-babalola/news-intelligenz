import { format, type SourceMessages } from "../../../../src/i18n";
import { ArrowUpRight } from "../../../_components/icons";
import styles from "../source.module.css";

type PdfActionProps = {
  href: string | null;
  host: string | null;
  label: string;
  messages: SourceMessages;
  emptyClassName?: string;
};

export function PdfAction({
  href,
  host,
  label,
  messages,
  emptyClassName = styles.mutedText,
}: PdfActionProps) {
  if (!href) {
    return <p className={emptyClassName}>{messages.noPdfLink}</p>;
  }
  return (
    <div className={styles.section}>
      <a
        className={styles.primaryButton}
        href={href}
        target="_blank"
        rel="noreferrer"
      >
        {label}
        <ArrowUpRight className={styles.icon} />
      </a>
      {host ? (
        <p className={styles.captionText}>
          {format(messages.externalLinkHost, { host })}
        </p>
      ) : null}
    </div>
  );
}
