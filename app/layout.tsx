import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = { title: "SMART ZONE | Discover More", description: "Shop a world of possibilities at SMART ZONE. Discover everyday essentials, tech, fashion, home and more." };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}
