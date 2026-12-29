"use client";

import { useEffect, useRef } from "react";
import type { Locale } from "../../../src/i18n";
import type { Theme } from "../../../src/theme";
import { loadTurnstileScript } from "./turnstile-script";
import type { TurnstileErrorKind } from "./verify-human-client";

type TurnstileWidgetProps = {
  siteKey: string;
  action: string;
  language: Locale;
  theme: Theme;
  appearance?: "always" | "interaction-only";
  resetCount: number;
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
  siteKey,
  action,
  language,
  theme,
  appearance = "interaction-only",
  resetCount,
  onToken,
  onExpired,
  onError,
  onBeforeInteractive,
  className,
}: TurnstileWidgetProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const widgetIdRef = useRef<string | null>(null);
  const loadAttemptRef = useRef(0);
  const lastResetRef = useRef(resetCount);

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
      })
      .catch(() => {
        if (attempt !== loadAttemptRef.current) return;
        callbacksRef.current.onError("unavailable");
      });
  };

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

  useEffect(() => {
    if (resetCount === lastResetRef.current) return;
    lastResetRef.current = resetCount;

    if (widgetIdRef.current !== null && window.turnstile) {
      window.turnstile.reset(widgetIdRef.current);
      return;
    }
    mountWidget.current();
  }, [resetCount]);

  return (
    <div
      ref={containerRef}
      className={className}
      data-turnstile-widget="true"
    />
  );
}
