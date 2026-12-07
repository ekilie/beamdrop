import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ImageResponse } from 'next/og';

export const ogSize = { width: 1200, height: 630 };

const colors = {
  background: '#f7f1e8',
  ink: '#2b1b12',
  muted: '#6e5646',
  accent: '#8a4b2b',
  rule: '#e2d3c1',
};

// Read once per build worker: IBM Plex Sans (the site font, OFL) and the Beamdrop icon.
const assets = Promise.all([
  readFile(path.join(process.cwd(), 'lib/og/fonts/IBMPlexSans-Regular.ttf')),
  readFile(path.join(process.cwd(), 'lib/og/fonts/IBMPlexSans-SemiBold.ttf')),
  readFile(path.join(process.cwd(), 'public/icon-192x192.png')),
]);

function clamp(text: string, max: number) {
  if (text.length <= max) return text;
  return `${text.slice(0, text.lastIndexOf(' ', max - 1)).replace(/[,.;:]$/, '')}…`;
}

export interface OgImageProps {
  title: string;
  description?: string;
  /** The small label above the title, like the section name. */
  eyebrow?: string;
}

export async function renderOgImage({ title, description, eyebrow }: OgImageProps) {
  const [regular, semibold, icon] = await assets;
  const iconSrc = `data:image/png;base64,${icon.toString('base64')}`;
  const titleSize = title.length > 40 ? 64 : title.length > 24 ? 76 : 88;

  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          backgroundColor: colors.background,
          fontFamily: 'IBM Plex Sans',
          color: colors.ink,
        }}
      >
        <div style={{ width: 16, height: '100%', backgroundColor: colors.accent }} />
        <div
          style={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            padding: '64px 80px 56px 72px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center' }}>
            {/* eslint-disable-next-line @next/next/no-img-element -- satori renders plain img */}
            <img src={iconSrc} width={72} height={72} style={{ borderRadius: 16 }} alt="" />
            <div style={{ display: 'flex', marginLeft: 22, fontSize: 36, fontWeight: 600 }}>
              Beamdrop
              <span style={{ marginLeft: 10, fontWeight: 400, color: colors.muted }}>Docs</span>
            </div>
          </div>

          <div
            style={{
              flex: 1,
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'center',
            }}
          >
            {eyebrow ? (
              <div
                style={{
                  fontSize: 26,
                  fontWeight: 600,
                  color: colors.accent,
                  textTransform: 'uppercase',
                  letterSpacing: 3,
                  marginBottom: 18,
                }}
              >
                {eyebrow}
              </div>
            ) : null}
            <div
              style={{
                fontSize: titleSize,
                fontWeight: 600,
                lineHeight: 1.08,
                letterSpacing: -1.5,
              }}
            >
              {clamp(title, 70)}
            </div>
            {description ? (
              <div
                style={{
                  marginTop: 26,
                  fontSize: 32,
                  lineHeight: 1.4,
                  color: colors.muted,
                  maxWidth: 960,
                }}
              >
                {clamp(description, 150)}
              </div>
            ) : null}
          </div>

          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              borderTop: `2px solid ${colors.rule}`,
              paddingTop: 24,
              fontSize: 26,
              color: colors.muted,
            }}
          >
            <span>docs.beamdrop.cloud</span>
            <span>Self-hosted file server</span>
          </div>
        </div>
      </div>
    ),
    {
      ...ogSize,
      fonts: [
        { name: 'IBM Plex Sans', data: regular, weight: 400, style: 'normal' },
        { name: 'IBM Plex Sans', data: semibold, weight: 600, style: 'normal' },
      ],
    },
  );
}
