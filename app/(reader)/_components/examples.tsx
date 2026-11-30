import styles from "../reader.module.css";

type ExamplesProps = {
  label: string;
  examples: readonly string[];
  onPick: (value: string) => void;
};

export function Examples({ label, examples, onPick }: ExamplesProps) {
  return (
    <div className={styles.examples}>
      <p className={styles.examplesLabel}>{label}</p>
      <ul className={styles.exampleList}>
        {examples.map((example) => (
          <li key={example}>
            <button
              className={styles.example}
              type="button"
              onClick={() => onPick(example)}
            >
              {example}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
