import Link from "next/link";
import { FileText } from "lucide-react";
import type { RelatedDoc } from "@/lib/related-docs";

interface RelatedDocsProps {
  docs: RelatedDoc[];
}

/**
 * Server-rendered list of other docs in the same section. It sits below the
 * article (outside `.bn-editor`, so the table of contents ignores it) and gives
 * crawlers and readers in-content links to neighbouring docs.
 */
export default function RelatedDocs({ docs }: RelatedDocsProps) {
  if (docs.length === 0) return null;

  return (
    <section
      aria-labelledby="related-docs-heading"
      className="max-w-[1000px] mx-auto mt-12 pt-8 border-t border-gray-200 dark:border-gray-800"
    >
      <h2
        id="related-docs-heading"
        className="text-lg font-semibold text-gray-900 dark:text-gray-100 mb-4"
      >
        Related docs
      </h2>
      <ul className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {docs.map((doc) => (
          <li key={doc.slug}>
            <Link
              href={`/${doc.slug}/`}
              className="flex items-start gap-2.5 rounded-md border border-gray-200 dark:border-gray-800 px-4 py-3 text-sm text-gray-700 dark:text-gray-300 hover:border-blue-300 hover:text-blue-700 dark:hover:border-blue-800 dark:hover:text-blue-300 transition-colors"
            >
              <FileText className="h-4 w-4 mt-0.5 shrink-0 text-gray-400" />
              <span className="leading-snug">{doc.title}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
