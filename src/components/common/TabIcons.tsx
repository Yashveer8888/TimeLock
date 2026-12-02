import React from 'react';
import Svg, { Circle, Path, Rect } from 'react-native-svg';
import type { MainTabKey } from '../../types/navigation';

interface TabIconProps {
  tab: MainTabKey;
  color: string;
  size?: number;
}

export const TabIcon: React.FC<TabIconProps> = ({
  tab,
  color,
  size = 20,
}) => {
  switch (tab) {
    case 'home':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Path
            d="M12 2L4 5.5V11.5C4 16.8 7.4 21.6 12 23C16.6 21.6 20 16.8 20 11.5V5.5L12 2Z"
            stroke={color}
            strokeWidth={2}
            strokeLinejoin="round"
          />
          <Circle cx={12} cy={12} r={3} fill={color} />
        </Svg>
      );
    case 'limits':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Circle cx={12} cy={12} r={9} stroke={color} strokeWidth={2} />
          <Path
            d="M12 7V12L15.5 14"
            stroke={color}
            strokeWidth={2}
            strokeLinecap="round"
          />
        </Svg>
      );
    case 'analytics':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Rect x={4} y={12} width={3.5} height={8} rx={1.5} fill={color} />
          <Rect x={10.25} y={7} width={3.5} height={13} rx={1.5} fill={color} />
          <Rect x={16.5} y={4} width={3.5} height={16} rx={1.5} fill={color} />
        </Svg>
      );
    case 'strict':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Rect
            x={5}
            y={10}
            width={14}
            height={11}
            rx={2.5}
            stroke={color}
            strokeWidth={2}
          />
          <Path
            d="M8 10V7C8 4.79 9.79 3 12 3C14.21 3 16 4.79 16 7V10"
            stroke={color}
            strokeWidth={2}
            strokeLinecap="round"
          />
        </Svg>
      );
  }
};
