import type { CatalogItem } from "./catalog";

type Searchable = Pick<CatalogItem, "name" | "tags" | "kind" | "technology"> &
  Partial<Pick<CatalogItem, "originalUrl" | "notionUrl">>;

export function matchesSearch(item: Searchable, query: string) {
  if (!query.trim()) return true;
  const fields = [item.name, item.kind, ...item.tags, ...item.technology, item.originalUrl, item.notionUrl]
    .join(" ").normalize("NFKC").toLowerCase();
  return query.normalize("NFKC").trim().toLowerCase().split(/\s+/).every(term => fields.includes(term));
}
