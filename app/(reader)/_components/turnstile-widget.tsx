"use client";

import { useEffect, useImperativeHandle, useRef, type Ref } from "react";
import type { Locale } from "../../../src/i18n";
import type { Theme } from "../../../src/theme";
import { loadTurnstileScript } from "./turnstile-script";

export type TurnstileErrorKind = "failed" | "unavailable";

export type TurnstileWidgetHandle = {
  reset: () => void;
};

type TurnstileWidgetProps = {
  ref?: Ref<TurnstileWidgetHandle>;
  siteKey: string;
  action: string;
  language: Locale;
  theme: Theme;
  appearance?: "always" | "interaction-only";
  onToken: (token: string) => void;
  onExpired: () => void;
  onError: (kind: TurnstileErrorKind) => void;
  onBeforeInteractive?: () => void;
  className?: string;
};

function toTurnstileTheme(theme: Theme): "auto" | "light" | "dark" {
  return theme === "system" ? "auto" : theme;
}

function preferredWidgetSize(): "normal" | "compact" {
  if (typeof window === "undefined" || !window.matchMedia) return "normal";
  return window.matchMedia("(max-width: 360px)").matches ? "compact" : "normal";
}

export function TurnstileWidget({
  ref,
  siteKey,
  action,
  language,
  theme,
  appearance = "interaction-only",
  onToken,
  onExpired,
  onError,
  onBeforeInteractive,
  className,
}: TurnstileWidgetProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const widgetIdRef = useRef<string | null>(null);
  const loadAttemptRef = useRef(0);

  const callbacksRef = useRef({
    onToken,
    onExpired,
    onError,
    onBeforeInteractive,
  });
  callbacksRef.current = {
    onToken,
    onExpired,
    onError,
    onBeforeInteractive,
  };

  const mountWidget = useRef<() => void>(() => {});
  mountWidget.current = () => {
    const attempt = ++loadAttemptRef.current;
    loadTurnstileScript()
      .then((api) => {
        if (
          attempt !== loadAttemptRef.current ||
          !containerRef.current ||
          widgetIdRef.current !== null
        ) {
          return;
        }
        try {
          widgetIdRef.current = api.render(containerRef.current, {
            sitekey: siteKey,
            action,
            theme: toTurnstileTheme(theme),
            language,
            appearance,
            size: preferredWidgetSize(),
            callback: (token) => callbacksRef.current.onToken(token),
            "expired-callback": () => callbacksRef.current.onExpired(),
            "error-callback": () => callbacksRef.current.onError("failed"),
            "timeout-callback": () => callbacksRef.current.onExpired(),
            "before-interactive-callback": () =>
              callbacksRef.current.onBeforeInteractive?.(),
          });
        } catch {
          if (attempt !== loadAttemptRef.current) return;
          callbacksRef.current.onError("failed");
        }
      })
      .catch(() => {
        if (attempt !== loadAttemptRef.current) return;
        callbacksRef.current.onError("unavailable");
      });
  };

  useImperativeHandle(ref, () => ({
    reset() {
      const widgetId = widgetIdRef.current;
      if (widgetId !== null && window.turnstile) {
        try {
          window.turnstile.reset(widgetId);
          return;
        } catch {
          try {
            window.turnstile.remove(widgetId);
          } catch {
            // Ignore teardown errors if the script already removed the node.
          }
          widgetIdRef.current = null;
        }
      }
      mountWidget.current();
    },
  }));

  useEffect(() => {
    mountWidget.current();
    return () => {
      loadAttemptRef.current += 1;
      const widgetId = widgetIdRef.current;
      widgetIdRef.current = null;
      if (widgetId !== null) {
        try {
          window.turnstile?.remove(widgetId);
        } catch {
          // Ignore teardown errors if the script already removed the node.
        }
      }
    };
  }, [siteKey, action, language, theme, appearance]);

  return (
    <div
      ref={containerRef}
      className={className}
      data-turnstile-widget="true"
    />
  );
}
