import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@ui-sdk/react/command";
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@ui-sdk/react/dialog";
import { X } from "lucide-react";
import {
  formatDate,
  plural,
  type LandingMessages,
  type Locale,
} from "../../../src/i18n";
import styles from "../reader.module.css";
import type { Candidate } from "./landing-state";

type ProceedingPickerProps = {
  open: boolean;
  question: string;
  candidates: Candidate[];
  language: Locale;
  messages: LandingMessages;
  recordNote: string | null;
  onOpenChange: (open: boolean) => void;
  onChoose: (apiId: string) => void;
  onRestoreFocus: () => HTMLElement | null;
};

function candidateLabel(
  candidate: Candidate,
  messages: LandingMessages,
  language: Locale,
) {
  return [
    candidate.title ?? messages.untitled,
    candidate.type,
    candidate.deliberationState,
    candidate.lastActivity
      ? formatDate(candidate.lastActivity, language)
      : null,
  ]
    .filter(Boolean)
    .join(" ");
}

export function ProceedingPicker({
  open,
  question,
  candidates,
  language,
  messages,
  recordNote,
  onOpenChange,
  onChoose,
  onRestoreFocus,
}: ProceedingPickerProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogBackdrop className={styles.backdrop} />
      {candidates.length ? (
        <DialogContent
          className={styles.dialog}
          initialFocus="input"
          finalFocus={onRestoreFocus}
        >
          <div className={styles.dialogHeader}>
            <div>
              <DialogTitle className={styles.dialogTitle}>
                {messages.pickerTitle}
              </DialogTitle>
              <DialogDescription className={styles.dialogDescription}>
                {plural(language, candidates.length, messages.chooseStatus)}
              </DialogDescription>
            </div>
            <DialogClose className={styles.close} aria-label={messages.close}>
              <X aria-hidden="true" size={18} />
            </DialogClose>
          </div>

          <p className={styles.dialogQuestion}>
            <span className={styles.dialogQuestionLabel}>{messages.label}</span>
            <span className={styles.dialogQuestionText}>{question}</span>
          </p>
          {recordNote ? (
            <p className={styles.dialogNote}>{recordNote}</p>
          ) : null}

          <Command
            className={styles.command}
            filter="contains"
            autoHighlight
            announcement={(change) => {
              if (change.type !== "results") return null;
              if (change.loading) return messages.command.loading;
              if (!change.count) return messages.command.noResults;
              return plural(language, change.count, messages.command.count);
            }}
            onAction={onChoose}
          >
            <CommandInput
              className={styles.commandInput}
              aria-label={messages.searchProceedings}
              placeholder={messages.searchProceedings}
            />
            <CommandEmpty className={styles.commandEmpty}>
              {messages.noCandidate}
            </CommandEmpty>
            <CommandList
              className={styles.commandList}
              aria-label={messages.pickerTitle}
            >
              {candidates.map((candidate) => (
                <CommandItem
                  key={candidate.apiId}
                  className={styles.commandItem}
                  value={candidate.apiId}
                  label={candidateLabel(candidate, messages, language)}
                >
                  <span className={styles.candidateTitle}>
                    {candidate.title ?? messages.untitled}
                  </span>
                  {candidate.type ||
                  candidate.deliberationState ||
                  candidate.lastActivity ? (
                    <span className={styles.candidateMeta}>
                      {candidate.type ? <span>{candidate.type}</span> : null}
                      {candidate.deliberationState ? (
                        <span>{candidate.deliberationState}</span>
                      ) : null}
                      {candidate.lastActivity ? (
                        <span>
                          {formatDate(candidate.lastActivity, language)}
                        </span>
                      ) : null}
                    </span>
                  ) : null}
                </CommandItem>
              ))}
            </CommandList>
          </Command>
        </DialogContent>
      ) : null}
    </Dialog>
  );
}
