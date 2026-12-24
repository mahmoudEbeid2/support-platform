import { type EmailProvider, type EmailSetup, emailSetup, hideSecrets, providerName, senderOf } from "./config";
import { EmailError, realTransports, type ReadyEmail, type Transport } from "./providers";

export interface EmailFailure {
  provider: EmailProvider;
  error: string;
  at: string;
}
export interface Delivery {
  provider: EmailProvider;
  /** Of the providers that were tried before the one that worked. */
  failures: EmailFailure[];
}

export class DeliveryError extends Error {
  constructor(readonly failures: EmailFailure[], /** Trying later can help. */ readonly again: boolean) {
    super(failures.map((f) => `${providerName[f.provider]}: ${f.error}`).join(" · "));
  }
}

export interface DeliverOptions {
  /** Without the fallback. */
  only?: EmailProvider;
  /** Before each provider gets the email. */
  beforeTry?: (provider: EmailProvider) => Promise<void>;
  transports?: Record<EmailProvider, Transport>;
  setup?: EmailSetup;
}

/** The primary, then the fallback once. */
export async function deliver(m: Omit<ReadyEmail, "from">, { only, beforeTry, transports = realTransports, setup = emailSetup() }: DeliverOptions = {}): Promise<Delivery> {
  const providers = [setup.primary, setup.fallback].filter((p): p is EmailProvider => p !== null && (!only || p === only));
  if (!providers.length) throw new Error(only ? `${providerName[only]} isn't set up in .env` : "Email isn't set up in .env");
  const failures: EmailFailure[] = [];
  for (const provider of providers) {
    await beforeTry?.(provider);
    try {
      await transports[provider]({ ...m, from: senderOf(provider) });
      return { provider, failures };
    } catch (err) {
      const kind = err instanceof EmailError ? err.kind : "provider";
      failures.push({ provider, error: hideSecrets((err as Error).message).slice(0, 300), at: new Date().toISOString() });
      if (kind !== "provider") throw new DeliveryError(failures, kind === "busy");
    }
  }
  throw new DeliveryError(failures, true);
}
