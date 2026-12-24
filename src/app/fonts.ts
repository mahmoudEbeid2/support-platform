import { Inter, JetBrains_Mono } from "next/font/google";

// "latin-ext" has the Turkish letters.
const inter = Inter({ subsets: ["latin", "latin-ext"], variable: "--font-inter" });
const mono = JetBrains_Mono({ subsets: ["latin", "latin-ext"], variable: "--font-jetbrains" });

export const fonts = `${inter.variable} ${mono.variable}`;
