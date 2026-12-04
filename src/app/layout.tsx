import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = { title: "JBM Fuel Validator", robots: { index: false, follow: false } };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en-ZA">
      <body className="min-h-screen font-sans antialiased">{children}</body>
    </html>
  );
}
