import { describe, expect, it } from 'vitest';
import { keepDiskManagedSegment } from '../src/lib/server-configs/write.js';

const segment = (admin: string, eol = '\r\n') =>
  ['//SQUAD-PANEL BEGIN', `Admin=${admin}:Moderator`, '//SQUAD-PANEL END'].join(eol);

describe('keepDiskManagedSegment (#203)', () => {
  const cases: Array<{
    name: string;
    restored: string;
    disk: string | null;
    content: string;
    preserved: boolean;
  }> = [
    {
      name: 'swaps the restored segment for the disk one, CRLF',
      restored: `${segment('A')}\r\n// v1\r\n`,
      disk: `${segment('B')}\r\n// v2\r\n`,
      content: `${segment('B')}\r\n// v1\r\n`,
      preserved: true,
    },
    {
      name: 'swaps the segment in an LF file and leaves the LF text alone',
      restored: `// head\n${segment('A', '\n')}\n// v1\n`,
      disk: `${segment('B', '\n')}\n`,
      content: `// head\n${segment('B', '\n')}\n// v1\n`,
      preserved: true,
    },
    {
      name: 'keeps the text above and below the segment from the restored version',
      restored: `// above v1\r\n${segment('A')}\r\n// below v1\r\n`,
      disk: `// above v2\r\n${segment('B')}\r\n// below v2\r\n`,
      content: `// above v1\r\n${segment('B')}\r\n// below v1\r\n`,
      preserved: true,
    },
    {
      name: 'handles a restored body without a final newline',
      restored: `// v1\r\n${segment('A')}`,
      disk: segment('B'),
      content: `// v1\r\n${segment('B')}`,
      preserved: true,
    },
    {
      name: 'prepends the disk segment when the restored body has none',
      restored: '// v1\r\n',
      disk: `${segment('B')}\r\n`,
      content: `${segment('B')}\r\n\r\n// v1\r\n`,
      preserved: true,
    },
    {
      name: 'treats an unterminated disk segment as running to the end of the file',
      restored: `${segment('A')}\r\n// v1\r\n`,
      disk: '//SQUAD-PANEL BEGIN\r\nAdmin=B:Moderator\r\n',
      content: '//SQUAD-PANEL BEGIN\r\nAdmin=B:Moderator\r\n\r\n// v1\r\n',
      preserved: true,
    },
    {
      name: 'strips a leading restored segment with the blank separator sync put after it',
      restored: `${segment('A')}\r\n\r\n// v1\r\n`,
      disk: '// v2\r\n',
      content: '// v1\r\n',
      preserved: false,
    },
    {
      name: 'strips a leading restored segment of a missing file',
      restored: `${segment('A')}\r\n// v1\r\n`,
      disk: null,
      content: '// v1\r\n',
      preserved: false,
    },
    {
      name: 'strips a restored segment in the middle together with one line break',
      restored: `// above\n${segment('A', '\n')}\n// below\n`,
      disk: '',
      content: '// above\n// below\n',
      preserved: false,
    },
    {
      name: 'strips a restored segment at the end of the file',
      restored: `// above\r\n${segment('A')}`,
      disk: '// v2\r\n',
      content: '// above\r\n',
      preserved: false,
    },
    {
      name: 'strips an unterminated restored segment through the end of the file',
      restored: '// above\r\n//SQUAD-PANEL BEGIN\r\nAdmin=A:Moderator\r\n',
      disk: null,
      content: '// above\r\n',
      preserved: false,
    },
    {
      name: 'strips a restored segment that is the whole file',
      restored: segment('A'),
      disk: null,
      content: '',
      preserved: false,
    },
    {
      name: 'returns the restored content unchanged when neither side has a segment',
      restored: '// v1\r\n',
      disk: '// v2\r\n',
      content: '// v1\r\n',
      preserved: false,
    },
  ];

  it.each(cases)('$name', ({ restored, disk, content, preserved }) => {
    expect(keepDiskManagedSegment(restored, disk)).toEqual({ content, preserved });
  });
});
