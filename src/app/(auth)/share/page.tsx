import type { Metadata } from "next";
import { AuthTitle } from "../title";
import { OpenShare } from "./open-share";

export const metadata: Metadata = { title: "Shared login", robots: { index: false, follow: false }, referrer: "no-referrer" };

// A click is needed on purpose: chats and email scanners open links and would use it up.
export default function SharePage() {
  return (
    <>
      <AuthTitle title="Someone shared a login with you">It is shown one time. Have a safe place ready to save it, such as a password manager.</AuthTitle>
      <OpenShare />
    </>
  );
}
