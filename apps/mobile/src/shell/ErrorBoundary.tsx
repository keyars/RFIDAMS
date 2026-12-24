import { Component, type ReactNode } from 'react';
import { View } from 'react-native';
import { AppText } from '../ui/AppText';
import { Button } from '../ui/Button';

/** A screen that fails shows this instead of a red error screen; "Try again" draws the screen once more. */
export class ErrorBoundary extends Component<{ children: ReactNode; label?: string }, { failed: boolean; detail: string | null }> {
  state = { failed: false, detail: null as string | null };
  static getDerivedStateFromError(error: unknown) {
    const msg = error instanceof Error ? error.message : String(error ?? '');
    return { failed: true, detail: msg.slice(0, 140) || null };
  }
  componentDidCatch(error: unknown) {
    if (__DEV__) console.warn(`[screen] ${this.props.label ?? ''} failed`, error);
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 12, backgroundColor: '#F4F6FB' }}>
        <AppText head weight={800} size={20}>This screen could not open</AppText>
        <AppText size={15} color="#5B6B8C" style={{ textAlign: 'center' }}>Your data is safe. Try again, or go back and open it from the menu.</AppText>
        {this.state.detail ? (
          <AppText size={12} color="#94A3B8" style={{ textAlign: 'center' }}>
            [{this.props.label ?? 'screen'}] {this.state.detail}
          </AppText>
        ) : null}
        <View style={{ width: 200 }}><Button label="Try again" onPress={() => this.setState({ failed: false, detail: null })} /></View>
      </View>
    );
  }
}
