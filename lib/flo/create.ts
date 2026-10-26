/**
 * The "Create" menu — what kind of thing this turn should end with.
 *
 * A skill says HOW to write; a create mode says WHAT artifact to leave behind.
 * They compose: `/angles` with Document mode produces an angles document, the
 * same skill with no mode just answers in the chat.
 */
export interface CreateMode {
  id: string;
  name: string;
  blurb: string;
  /** Appended to the user's message, after any skill brief. */
  instruction: string;
}

export const CREATE_MODES: CreateMode[] = [
  {
    id: 'image',
    name: 'Image',
    blurb: 'Generate and compare image variations.',
    instruction:
      'End this turn by calling generate_image. If the request is vague, ask one clarifying ' +
      'question first rather than burning credits on a guess. When the user wants variations, ' +
      'generate two or three that differ in one deliberate way each, and say what that ' +
      'difference is so the comparison is useful.',
  },
  {
    id: 'video',
    name: 'Video',
    blurb: 'Turn an idea or image into a video take.',
    instruction:
      'End this turn by calling generate_video. Keep the motion small — one subject action ' +
      'and one camera move — because these are short image-to-video clips and over-asking for ' +
      'motion is the usual cause of a wasted take. Confirm the length with the user unless ' +
      'they were explicit.',
  },
  {
    id: 'document',
    name: 'Document',
    blurb: 'Markdown is saved to this conversation and project.',
    instruction:
      'End this turn by calling save_document with kind "document" and the complete piece in ' +
      'markdown. Then summarise it in the chat in two or three lines — do not paste the ' +
      'document back.',
  },
  {
    id: 'research',
    name: 'Research',
    blurb: 'Create a sourced research artifact.',
    instruction:
      'End this turn by calling save_document with kind "research". Every claim must be ' +
      'attributed: say whether it came from the brand documents, the project files, or your ' +
      'own inference. Mark gaps as gaps instead of filling them.',
  },
];

const BY_ID = new Map(CREATE_MODES.map((m) => [m.id, m]));
export function getCreateMode(id: string): CreateMode | undefined {
  return BY_ID.get(id);
}
