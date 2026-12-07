import type { BaseLayoutProps } from 'fumadocs-ui/layouts/shared';
import { appName, gitConfig } from './shared';

export function baseOptions(): BaseLayoutProps {
  return {
    nav: {
      title: (
        <span className="inline-flex items-center gap-2 font-semibold">
          {/* The Beamdrop icon, same file as the favicon and beamdrop.cloud. */}
          {/* eslint-disable-next-line @next/next/no-img-element -- static export, no image optimiser */}
          <img
            src="/icon-192x192.png"
            alt=""
            aria-hidden
            width={24}
            height={24}
            className="size-6 rounded-[22%]"
          />
          {appName}
        </span>
      ),
      url: '/',
    },
    githubUrl: `https://github.com/${gitConfig.user}/${gitConfig.repo}`,
    links: [
      {
        text: 'Website',
        url: 'https://beamdrop.cloud',
        external: true,
      },
    ],
  };
}
