interface Hosts { incoming: string; outgoing: string; outgoingPort?: number; outgoingSecurity?: "starttls"; webmail: string }

/** Where a mail program finds the servers of the big ones. Everyone else has them on their own domain. */
const HOSTS: Record<string, Hosts> = {
  "Google Workspace": { incoming: "imap.gmail.com", outgoing: "smtp.gmail.com", webmail: "https://mail.google.com" },
  "Microsoft 365": { incoming: "outlook.office365.com", outgoing: "smtp.office365.com", outgoingPort: 587, outgoingSecurity: "starttls", webmail: "https://outlook.office.com" },
  Zoho: { incoming: "imappro.zoho.com", outgoing: "smtppro.zoho.com", webmail: "https://mail.zoho.com" },
  Yandex: { incoming: "imap.yandex.com", outgoing: "smtp.yandex.com", webmail: "https://mail.yandex.com" },
  Hostinger: { incoming: "imap.hostinger.com", outgoing: "smtp.hostinger.com", webmail: "https://mail.hostinger.com" },
  Titan: { incoming: "imap.titan.email", outgoing: "smtp.titan.email", webmail: "https://app.titan.email" },
  Namecheap: { incoming: "mail.privateemail.com", outgoing: "mail.privateemail.com", webmail: "https://privateemail.com" },
  "iCloud Mail": { incoming: "imap.mail.me.com", outgoing: "smtp.mail.me.com", outgoingPort: 587, outgoingSecurity: "starttls", webmail: "https://www.icloud.com/mail" },
  Fastmail: { incoming: "imap.fastmail.com", outgoing: "smtp.fastmail.com", webmail: "https://app.fastmail.com" },
};

/** Only a start: people can change it. */
export function mailHosts(provider: string, domain: string) {
  const known = HOSTS[provider];
  return {
    incomingHost: known?.incoming ?? `mail.${domain}`, incomingPort: 993, incomingSecurity: "ssl" as const,
    outgoingHost: known?.outgoing ?? `mail.${domain}`, outgoingPort: known?.outgoingPort ?? 465, outgoingSecurity: known?.outgoingSecurity ?? ("ssl" as const),
    webmailUrl: known?.webmail ?? "",
  };
}
