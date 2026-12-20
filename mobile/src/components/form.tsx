import type { ReactNode } from 'react';
import { ScrollView, StyleSheet } from 'react-native';

/** A column of fields and buttons that stays clear of the keyboard. */
export function Form({ children }: { children: ReactNode }) {
  return (
    <ScrollView
      automaticallyAdjustKeyboardInsets
      contentInsetAdjustmentBehavior="automatic"
      // Without this, the top goes under the header when the keyboard opens.
      scrollToOverflowEnabled
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={styles.form}
    >
      {children}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  form: {
    width: '100%',
    maxWidth: 480,
    alignSelf: 'center',
    gap: 18,
    padding: 24,
  },
});
