import type { ChapterRecord, SegmentRecord } from '../storage/types';

/** Conservative heading-only defaults; narrative forewords/introductions stay included. */
export function defaultSkipReason(title: string): string | null {
  const heading = title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  if (
    /^(copyright(?: page| information| notice)?|publishing (?:info|information)|publication (?:details|information)|imprint|colophon|title page|half title|all rights reserved)$/.test(
      heading
    )
  ) {
    return 'Publishing information';
  }
  if (
    /^(table of contents|contents|bibliography|bibliographies|references|endnotes|notes and references|glossary|index|indexes|indices|subject index|name index|index of (?:names|subjects)|list of (?:figures|tables|illustrations))$/.test(
      heading
    )
  ) {
    return 'Reference listing';
  }
  if (
    /^(also by(?: .+)?|other books by .+|books by .+|about the (?:author|publisher))$/.test(heading)
  ) {
    return 'Book information';
  }
  return null;
}

export function chapterIsIncluded(chapter: ChapterRecord): boolean {
  return (
    chapter.narration === 'include' ||
    (chapter.narration !== 'exclude' && defaultSkipReason(chapter.title) === null)
  );
}

export function narrationSegments(
  segments: SegmentRecord[],
  chapters: ChapterRecord[]
): SegmentRecord[] {
  const excluded = new Set(
    chapters.filter((chapter) => !chapterIsIncluded(chapter)).map((chapter) => chapter.id)
  );
  return segments.filter((segment) => !excluded.has(segment.chapterId));
}
