import childProcess from 'node:child_process';

interface Animation {
  size: string;
  prompt: string;
  encode: (png: Buffer) => Promise<Buffer>;
}

const magick = (args: string[], signal: AbortSignal, input?: Buffer): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const child = childProcess.execFile(
      'magick',
      args,
      {encoding: 'buffer', signal, maxBuffer: 32 * 1024 * 1024},
      (failure, stdout) => {
        if (failure?.code === 'ENOENT') {
          reject(
            new Error('GIF generation requires ImageMagick (magick on PATH)', {cause: failure}),
          );
        } else if (failure) {
          reject(failure);
        } else {
          resolve(stdout);
        }
      },
    );

    child.stdin?.on('error', reject).end(input);
  });

export const animation = async (
  frames: number,
  signal: AbortSignal,
  delay = 180,
): Promise<Animation> => {
  // check the encoder before spending an image request
  await magick(['-version'], signal);
  const columns = Math.ceil(Math.sqrt(frames));
  const rows = Math.ceil(frames / columns);

  return {
    size: `1536x${(1536 * rows) / columns}`,
    prompt: `Create one sprite sheet for a seamless ${frames}-frame loop. Use an exact ${columns}-column by ${rows}-row grid of equal cells covering the canvas edge to edge. Place successive poses left to right, then top to bottom. Leave unused cells blank. Keep framing, scale and background fixed. No gutters, borders, grid lines, labels or frame numbers.`,
    encode: (png: Buffer): Promise<Buffer> => {
      const width = Math.floor(png.readUInt32BE(16) / columns);
      const height = Math.floor(png.readUInt32BE(20) / rows);

      return magick(
        [
          'png:-',
          '-extent',
          `${width * columns}x${height * rows}`,
          '-crop',
          `${width}x${height}`,
          '+repage',
          ...(frames === rows * columns ? [] : ['-delete', `${frames}--1`]),
          '-set',
          'delay',
          String(delay / 10),
          '-set',
          'dispose',
          'background',
          '-loop',
          '0',
          'gif:-',
        ],
        signal,
        png,
      );
    },
  };
};
