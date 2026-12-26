"use client";

import type { FormEvent } from "react";
import { useState } from "react";
import { formatMessage, uiStringsFor } from "@/lib/ui-strings";

const ui = uiStringsFor("en");

type Status = { kind: "idle" | "sending" | "ok" | "error"; message: string };

export default function ContactForm() {
  const [status, setStatus] = useState<Status>({ kind: "idle", message: "" });

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    setStatus({ kind: "sending", message: ui.formSending });
    try {
      const response = await fetch("/api/_site/contact", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: String(data.get("email") ?? ""),
          message: String(data.get("message") ?? ""),
        }),
      });
      if (!response.ok) throw new Error(String(response.status));
      const email = String(data.get("email") ?? "");
      setStatus({ kind: "ok", message: formatMessage(ui.formStored, { email }) });
      form.reset();
    } catch {
      setStatus({ kind: "error", message: ui.formError });
    }
  }

  return (
    <form className="contact-form" data-shipsite-contact onSubmit={onSubmit}>
      <div className="contact-field">
        <label htmlFor="contact-email">Your email</label>
        <input
          id="contact-email"
          name="email"
          type="email"
          required
          autoComplete="email"
          placeholder="you@example.com"
        />
      </div>
      <div className="contact-field">
        <label htmlFor="contact-message">Message</label>
        <textarea
          id="contact-message"
          name="message"
          rows={7}
          required
          placeholder="What can we help with?"
        />
      </div>
      <button type="submit" className="btn btn-primary" disabled={status.kind === "sending"}>
        {status.kind === "sending" ? ui.formSending : "Send message"}
      </button>
      <p
        className={`contact-status${status.kind === "error" ? " is-error" : ""}${
          status.kind === "ok" ? " is-ok" : ""
        }`}
        data-shipsite-status
        role="status"
        aria-live="polite"
      >
        {status.message}
      </p>
    </form>
  );
}
