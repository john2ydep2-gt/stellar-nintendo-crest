import React from 'react';
import Link from 'next/link';

export default function Footer() {
  return (
    <footer className="border-t border-gray-200 bg-white">
      <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
        <div className="flex flex-col items-center justify-between gap-4 sm:flex-row">
          <p className="text-sm text-gray-500">
            &copy; {new Date().getFullYear()} Handsoff. All rights reserved.
          </p>
          <nav className="flex items-center gap-6" aria-label="Footer">
            <Link
              href="/about"
              className="text-sm text-gray-500 transition-colors motion-safe:transition-transform motion-safe:hover:scale-105 hover:text-gray-900"
            >
              About
            </Link>
            <Link
              href="/privacy"
              className="text-sm text-gray-500 transition-colors motion-safe:transition-transform motion-safe:hover:scale-105 hover:text-gray-900"
            >
              Privacy
            </Link>
            <Link
              href="/terms"
              className="text-sm text-gray-500 transition-colors motion-safe:transition-transform motion-safe:hover:scale-105 hover:text-gray-900"
            >
              Terms
            </Link>
          </nav>
        </div>
      </div>
    </footer>
  );
}
