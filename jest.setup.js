/* eslint-env jest */
jest.mock('react-native-nitro-modules', () => ({
  NitroModules: {
    createHybridObject: jest.fn(),
  },
}));

jest.mock('react-native-svg', () => {
  const React = require('react');
  const { View, Text } = require('react-native');
  const mockComponent = (name: string) =>
    (props: Record<string, unknown>) =>
      React.createElement(View, { ...props, accessibilityLabel: name });
  return {
    __esModule: true,
    default: mockComponent('Svg'),
    Svg: mockComponent('Svg'),
    Circle: mockComponent('Circle'),
    Rect: mockComponent('Rect'),
    Path: mockComponent('Path'),
    Line: mockComponent('Line'),
    Ellipse: mockComponent('Ellipse'),
    G: mockComponent('G'),
    Text: (props: Record<string, unknown>) => React.createElement(Text, props),
  };
});
