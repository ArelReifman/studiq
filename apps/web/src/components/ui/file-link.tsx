"use client";

import { useState, type MouseEvent, type ReactNode } from "react";
import { api } from "@/lib/api";
import { useT } from "@/i18n";
import { cn } from "@/lib/utils";

interface Props {
  /** API path that returns { url }, e.g. `/files/lesson/<id>/material`. */
  path: string;
  className?: string;
  title?: string;
  children: ReactNode;
}

/**
 * A link to a stored file. Files are private: the server checks the user may
 * see this one and returns a link that expires in two minutes, which the
 * browser then opens (and saves under the file's own name). The request goes
 * through the normal API client, so it carries the current, refreshed login.
 */
export function FileLink({ path, className, title, children }: Props) {
  const t = useT();
  const [busy, setBusy] = useState(false);

  async function open(e: MouseEvent<HTMLAnchorElement>) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      const { url } = await api.get<{ url: string }>(path);
      window.location.assign(url);
    } catch {
      window.alert(t("files.openFailed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <a
      href="#"
      onClick={open}
      aria-busy={busy}
      title={title}
      className={cn(className, busy && "opacity-60")}
    >
      {children}
    </a>
  );
}
