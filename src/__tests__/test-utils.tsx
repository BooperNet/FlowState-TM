import { render, RenderOptions } from '@testing-library/react';
import { ReactElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { ToastProvider } from '../contexts/ToastContext';
import { TutorialProvider } from '../contexts/TutorialContext';

// Custom render function with common providers
export function renderWithProviders(
  ui: ReactElement,
  options?: Omit<RenderOptions, 'wrapper'>
) {
  return render(
    <MemoryRouter>
      <ToastProvider>
        <TutorialProvider>
          {ui}
        </TutorialProvider>
      </ToastProvider>
    </MemoryRouter>,
    { ...options }
  );
}

// Re-export everything from testing library
// eslint-disable-next-line react-refresh/only-export-components
export * from '@testing-library/react';
export { default as userEvent } from '@testing-library/user-event';
