import type { Metadata } from 'next'
import './globals.css'

export const metadata: Metadata = {
  title: 'Clear Advance',
  description: 'Clear Advance client platform',
  // Internal tooling behind a login. It must never be indexed.
  robots: { index: false, follow: false },
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  )
}
