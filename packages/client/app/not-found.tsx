import type { Metadata } from "next";
import Link from "next/link";
import { FileQuestion } from "lucide-react";
import { Button } from "@/components/ui/button";

export const metadata: Metadata = {
  title: "Document not found",
};

export default function NotFound() {
  return (
    <div className="max-w-2xl mx-auto px-6 py-24 text-center">
      <FileQuestion className="h-12 w-12 mx-auto mb-4 text-gray-300 dark:text-gray-600" aria-hidden />
      <h1 className="text-3xl font-medium tracking-tight text-gray-800 dark:text-gray-100 mb-3">
        Document not found
      </h1>
      <p className="text-base text-gray-500 dark:text-gray-400 mb-8">
        This page may have been moved or removed. Use search or the sidebar to find what you need.
      </p>
      <Button asChild variant="outline">
        <Link href="/">Back to documentation home</Link>
      </Button>
    </div>
  );
}
