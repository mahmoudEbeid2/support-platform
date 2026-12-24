import type { Metadata } from "next";
import { Toaster } from "@/ui/toast";
import { fonts } from "./fonts";
import "./globals.css";

export const metadata: Metadata = { title: { default: "Support", template: "%s · Support" }, robots: { index: false, follow: false } };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" dir="ltr" className={fonts}>
      <body>
        {children}
        <Toaster />
      </body>
    </html>
  );
}
