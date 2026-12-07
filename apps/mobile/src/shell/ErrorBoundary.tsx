import { Component, type ReactNode } from 'react';
import { View } from 'react-native';
import { AppText } from '../ui/AppText';
import { Button } from '../ui/Button';

/** A screen that fails shows this instead of a red error screen; "Try again" draws the screen once more. */
export class ErrorBoundary extends Component<{ children: ReactNode; label?: string }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: unknown) { if (__DEV__) console.warn(`[screen] ${this.props.label ?? ''} failed`, error); }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 12, backgroundColor: '#F4F6FB' }}>
        <AppText head weight={800} size={20}>This screen could not open</AppText>
        <AppText size={15} color="#5B6B8C" style={{ textAlign: 'center' }}>Your data is safe. Try again, or go back and open it from the menu.</AppText>
        <View style={{ width: 200 }}><Button label="Try again" onPress={() => this.setState({ failed: false })} /></View>
      </View>
    );
  }
}
