import { describe, expect, it } from 'vitest';
import { buttonClasses, type ButtonVariant } from './button.tsx';

describe('buttonClasses', () => {
  it.each<ButtonVariant>(['primary', 'secondary', 'ghost', 'danger'])(
    'never fades a hovered %s button: transparency lowers the contrast of its text',
    (variant) => {
      expect(buttonClasses(variant)).not.toMatch(/hover:opacity/);
    },
  );
});
