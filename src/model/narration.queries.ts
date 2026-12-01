import { publicChild } from "./visibility";

export const getPublishedSectionNarrationQuery = `
  SELECT
    exhibition.title AS exhibition_title,
    exhibition.description AS exhibition_description,
    section.id AS section_id,
    section.title AS section_title,
    section.introduction,
    section.section_order,
    COALESCE(stories.items, '[]'::jsonb) AS stories,
    COALESCE(artifacts.items, '[]'::jsonb) AS artifacts,
    COALESCE(events.items, '[]'::jsonb) AS events
  FROM exhibitions exhibition
  JOIN sections section ON section.exhibition_id = exhibition.id
  LEFT JOIN LATERAL (
    SELECT jsonb_agg(
      jsonb_build_object(
        'title', story.title,
        'excerpt', story.excerpt,
        'content', story.content
      )
      ORDER BY story.created_at ASC, story.id ASC
    ) AS items
    FROM stories story
    WHERE story.section_id = section.id
      AND ${publicChild("story")}
  ) stories ON true
  LEFT JOIN LATERAL (
    SELECT jsonb_agg(
      jsonb_build_object(
        'title', artifact.title,
        'artifact_type', artifact.artifact_type,
        'description', artifact.description,
        'historical_context', artifact.historical_context
      )
      ORDER BY artifact.title ASC, artifact.id ASC
    ) AS items
    FROM artifacts artifact
    WHERE artifact.section_id = section.id
      AND ${publicChild("artifact")}
  ) artifacts ON true
  LEFT JOIN LATERAL (
    SELECT jsonb_agg(
      jsonb_build_object(
        'title', event.title,
        'date_display', event.date_display,
        'event_date', event.event_date,
        'description', event.description
      )
      ORDER BY event.event_date ASC NULLS LAST, event.id ASC
    ) AS items
    FROM events event
    WHERE event.section_id = section.id
      AND ${publicChild("event")}
  ) events ON true
  WHERE exhibition.slug = $1
    AND section.id = $2
    AND exhibition.status = 'published';
`;
