import React from 'react';

export type EcomPlatformKey = 'shopee' | 'tiktok' | 'lazada' | 'tiki';

export interface EcomPlatformMeta {
  key: EcomPlatformKey;
  label: string;
  badgeClass: string;
  codeClass: string;
}

export function detectEcomPlatform(orderSource?: string | null): EcomPlatformMeta | null {
  if (!orderSource) return null;
  const s = orderSource.toLowerCase();
  if (s.includes('shopee')) {
    return {
      key: 'shopee',
      label: 'Shopee',
      badgeClass: 'bg-[#FFF1ED] text-[#EE4D2D] border-[#FFD3C7]',
      codeClass: 'text-[#C93B1D] bg-[#FFF5F2] border-[#FFD3C7] hover:bg-[#FFE6DF]'
    };
  }
  if (s.includes('tiktok')) {
    return {
      key: 'tiktok',
      label: 'TikTok',
      badgeClass: 'bg-gray-900 text-white border-gray-800',
      codeClass: 'text-gray-800 bg-gray-100 border-gray-300 hover:bg-gray-200'
    };
  }
  if (s.includes('lazada')) {
    return {
      key: 'lazada',
      label: 'Lazada',
      badgeClass: 'bg-[#EEF0FF] text-[#0F146D] border-[#C9D0FF]',
      codeClass: 'text-[#0F146D] bg-[#F2F4FF] border-[#C9D0FF] hover:bg-[#E2E6FF]'
    };
  }
  if (s.includes('tiki')) {
    return {
      key: 'tiki',
      label: 'Tiki',
      badgeClass: 'bg-[#EBF6FF] text-[#0B74E5] border-[#BBE0FF]',
      codeClass: 'text-[#0B74E5] bg-[#F0F8FF] border-[#BBE0FF] hover:bg-[#DCEFFF]'
    };
  }
  return null;
}

interface EcomPlatformAvatarProps {
  platform: EcomPlatformKey;
  size?: number;
  title?: string;
  className?: string;
}

export const EcomPlatformAvatar: React.FC<EcomPlatformAvatarProps> = ({
  platform,
  size = 24,
  title,
  className = ''
}) => {
  if (platform === 'shopee') {
    return (
      <span
        title={title || 'Shopee'}
        style={{ width: size, height: size }}
        className={`inline-flex items-center justify-center rounded-lg bg-[#EE4D2D] shadow-sm shrink-0 select-none ${className}`}
      >
        <svg viewBox="0 0 24 24" width={size * 0.72} height={size * 0.72} fill="none" aria-hidden="true">
          <path
            d="M8.5 8V6.8C8.5 4.9 10.05 3.4 12 3.4C13.95 3.4 15.5 4.9 15.5 6.8V8"
            stroke="#FFFFFF"
            strokeWidth="1.9"
            strokeLinecap="round"
          />
          <rect x="4.5" y="7.8" width="15" height="12.7" rx="2.4" fill="#FFFFFF" />
          <path
            d="M14.4 11.7C14.1 11.1 13.2 10.7 12.1 10.7C10.8 10.7 10 11.3 10 12.2C10 13.1 10.9 13.5 12.2 13.8C13.5 14.1 14.5 14.6 14.5 15.8C14.5 17 13.4 17.8 11.9 17.8C10.6 17.8 9.7 17.2 9.4 16.4"
            stroke="#EE4D2D"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
        </svg>
      </span>
    );
  }

  if (platform === 'tiktok') {
    return (
      <span
        title={title || 'TikTok Shop'}
        style={{ width: size, height: size }}
        className={`inline-flex items-center justify-center rounded-lg bg-[#010101] shadow-sm shrink-0 select-none ${className}`}
      >
        <svg viewBox="0 0 24 24" width={size * 0.72} height={size * 0.72} fill="none" aria-hidden="true">
          {/* Cyan offset */}
          <path
            d="M14.2 5.2C14.9 6.6 16.1 7.5 17.6 7.7V10.1C16.3 10 15.1 9.5 14.1 8.8V14.3C14.1 17 11.9 19.1 9.2 19.1C6.6 19.1 4.5 17 4.5 14.4C4.5 11.8 6.6 9.7 9.2 9.7C9.5 9.7 9.8 9.7 10.1 9.8V12.2C9.8 12.1 9.5 12 9.2 12C7.9 12 6.9 13 6.9 14.3C6.9 15.6 7.9 16.6 9.2 16.6C10.5 16.6 11.5 15.6 11.5 14.3V5.2H14.2Z"
            fill="#25F4EE"
            transform="translate(-0.7, -0.5)"
          />
          {/* Pink offset */}
          <path
            d="M14.2 5.2C14.9 6.6 16.1 7.5 17.6 7.7V10.1C16.3 10 15.1 9.5 14.1 8.8V14.3C14.1 17 11.9 19.1 9.2 19.1C6.6 19.1 4.5 17 4.5 14.4C4.5 11.8 6.6 9.7 9.2 9.7C9.5 9.7 9.8 9.7 10.1 9.8V12.2C9.8 12.1 9.5 12 9.2 12C7.9 12 6.9 13 6.9 14.3C6.9 15.6 7.9 16.6 9.2 16.6C10.5 16.6 11.5 15.6 11.5 14.3V5.2H14.2Z"
            fill="#FE2C55"
            transform="translate(0.7, 0.5)"
          />
          {/* White main */}
          <path
            d="M14.2 5.2C14.9 6.6 16.1 7.5 17.6 7.7V10.1C16.3 10 15.1 9.5 14.1 8.8V14.3C14.1 17 11.9 19.1 9.2 19.1C6.6 19.1 4.5 17 4.5 14.4C4.5 11.8 6.6 9.7 9.2 9.7C9.5 9.7 9.8 9.7 10.1 9.8V12.2C9.8 12.1 9.5 12 9.2 12C7.9 12 6.9 13 6.9 14.3C6.9 15.6 7.9 16.6 9.2 16.6C10.5 16.6 11.5 15.6 11.5 14.3V5.2H14.2Z"
            fill="#FFFFFF"
          />
        </svg>
      </span>
    );
  }

  if (platform === 'lazada') {
    return (
      <span
        title={title || 'Lazada'}
        style={{ width: size, height: size }}
        className={`inline-flex items-center justify-center rounded-lg bg-[#0F146D] shadow-sm shrink-0 select-none ${className}`}
      >
        <svg viewBox="0 0 24 24" width={size * 0.75} height={size * 0.75} fill="none" aria-hidden="true">
          <defs>
            <linearGradient id="lazadaHeartGrad" x1="3" y1="5" x2="21" y2="20" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#FF9A1F" />
              <stop offset="50%" stopColor="#FF3D77" />
              <stop offset="100%" stopColor="#9B2CFF" />
            </linearGradient>
          </defs>
          <path
            d="M12 19.5C12 19.5 4.2 15.1 4.2 9.3C4.2 6.9 6.1 5 8.4 5C9.9 5 11.2 5.8 12 7C12.8 5.8 14.1 5 15.6 5C17.9 5 19.8 6.9 19.8 9.3C19.8 15.1 12 19.5 12 19.5Z"
            fill="url(#lazadaHeartGrad)"
          />
          <path d="M9.8 9.2V14.2H14.2" stroke="#FFFFFF" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </span>
    );
  }

  // Tiki
  return (
    <span
      title={title || 'Tiki'}
      style={{ width: size, height: size }}
      className={`inline-flex items-center justify-center rounded-lg bg-[#1A94FF] shadow-sm shrink-0 select-none ${className}`}
    >
      <svg viewBox="0 0 24 24" width={size * 0.72} height={size * 0.72} fill="none" aria-hidden="true">
        <path d="M5.5 7.5H18.5M12 7.5V17.5" stroke="#FFFFFF" strokeWidth="2.6" strokeLinecap="round" />
        <circle cx="17.5" cy="15.5" r="1.8" fill="#FFE818" />
      </svg>
    </span>
  );
};
