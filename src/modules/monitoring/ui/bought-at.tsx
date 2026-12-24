import { textLink } from "@/ui/kit";

export interface Bought {
  registrar: string | null;
  url: string | null;
  reseller: string | null;
  pay: { at: string | null; url: string | null } | null;
}

/** A company, with a link when we have one. Without a name, the address of the link. */
export const Company = ({ name, url }: { name: string | null; url: string | null }) =>
  url ? <a href={url} target="_blank" rel="noreferrer" className={`${textLink} wrap-anywhere`}>{name ?? new URL(url).hostname}</a> : <span className="wrap-anywhere text-fg-2">{name}</span>;

/** "Bought at: Natro (registrar) · via X (reseller) · we pay at: Y" */
export function BoughtAt({ registrar, url, reseller, pay }: Bought) {
  const paid = pay && (pay.at || pay.url) ? pay : null;
  if (!registrar && !reseller && !paid) return null;
  return (
    <p className="text-muted">
      {registrar && <>Bought at: <Company name={registrar} url={url} /> (registrar)</>}
      {reseller && <>{registrar ? " · via " : "Bought via "}<span className="wrap-anywhere text-fg-2">{reseller}</span> (reseller)</>}
      {paid && <>{registrar || reseller ? " · we pay at: " : "We pay at: "}<Company name={paid.at} url={paid.url} /></>}
    </p>
  );
}
