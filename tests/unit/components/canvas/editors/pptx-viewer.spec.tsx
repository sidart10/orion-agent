/**
 * PptxViewer Component Tests — Vertical scroll layout
 */

import { describe, test, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';

// Mock Tauri APIs
const mockReadFile = vi.fn();
vi.mock('@tauri-apps/plugin-fs', () => ({
  readFile: (...args: unknown[]) => mockReadFile(...args),
}));

vi.mock('@tauri-apps/plugin-opener', () => ({
  openPath: vi.fn(),
}));

// Mock pptx-to-html
const mockPptxToHtml = vi.fn();
vi.mock('@jvmr/pptx-to-html', () => ({
  pptxToHtml: (...args: unknown[]) => mockPptxToHtml(...args),
}));

vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock('@/lib/path-service', () => ({
  isPathServiceReady: vi.fn(() => true),
  getOrionRoot: () => '/Users/test/Orion/vaults/uid123',
}));

import PptxViewer, { parseSlideDimensions } from '@/components/canvas/editors/PptxViewer';

describe('PptxViewer', () => {
  const testPath = '/Users/test/presentation.pptx';
  const fakeBuffer = new Uint8Array([1, 2, 3]);
  const fakeSlides = ['<div>Slide 1</div>', '<div>Slide 2</div>', '<div>Slide 3</div>'];

  beforeEach(() => {
    vi.clearAllMocks();
    mockReadFile.mockResolvedValue(fakeBuffer);
    mockPptxToHtml.mockResolvedValue(fakeSlides);
  });

  test('shows loading state while parsing', () => {
    mockPptxToHtml.mockReturnValue(new Promise(() => {}));
    render(<PptxViewer filePath={testPath} />);
    expect(screen.getByText('Parsing presentation...')).toBeInTheDocument();
  });

  test('shows error state on parse failure', async () => {
    mockPptxToHtml.mockRejectedValue(new Error('Invalid PPTX'));
    render(<PptxViewer filePath={testPath} />);
    await waitFor(() => {
      expect(screen.getByText('Failed to open presentation: Invalid PPTX')).toBeInTheDocument();
    });
    expect(screen.getByText('Open in system app')).toBeInTheDocument();
  });

  test('shows "No slides found" for empty presentation', async () => {
    mockPptxToHtml.mockResolvedValue([]);
    render(<PptxViewer filePath={testPath} />);
    await waitFor(() => {
      expect(screen.getByText('No slides found')).toBeInTheDocument();
    });
  });

  test('shows slide count in toolbar', async () => {
    render(<PptxViewer filePath={testPath} />);
    await waitFor(() => {
      expect(screen.getByTestId('slide-counter')).toHaveTextContent('3 slides');
    });
  });

  test('renders all slides vertically', async () => {
    render(<PptxViewer filePath={testPath} />);
    await waitFor(() => {
      const allSlides = screen.getAllByTestId('pptx-slide');
      expect(allSlides).toHaveLength(3);
    });
  });

  test('each slide contains its HTML content', async () => {
    render(<PptxViewer filePath={testPath} />);
    await waitFor(() => {
      const allSlides = screen.getAllByTestId('pptx-slide');
      expect(allSlides[0].innerHTML).toContain('Slide 1');
      expect(allSlides[1].innerHTML).toContain('Slide 2');
      expect(allSlides[2].innerHTML).toContain('Slide 3');
    });
  });

  test('shows slide number labels', async () => {
    render(<PptxViewer filePath={testPath} />);
    await waitFor(() => {
      expect(screen.getByText('1')).toBeInTheDocument();
      expect(screen.getByText('2')).toBeInTheDocument();
      expect(screen.getByText('3')).toBeInTheDocument();
    });
  });

  test('shows "Presentation" label in toolbar', async () => {
    render(<PptxViewer filePath={testPath} />);
    await waitFor(() => {
      expect(screen.getByText('Presentation')).toBeInTheDocument();
    });
  });

  test('has open in system app button', async () => {
    render(<PptxViewer filePath={testPath} />);
    await waitFor(() => {
      expect(screen.getByLabelText('Open in system app')).toBeInTheDocument();
    });
  });

  test('slides use zoom for scaling instead of transform', async () => {
    render(<PptxViewer filePath={testPath} />);
    await waitFor(() => {
      const allSlides = screen.getAllByTestId('pptx-slide');
      const style = allSlides[0].style;
      // zoom is used for layout-aware scaling (check cssText as jsdom may not expose .zoom directly)
      expect(style.zoom || style.cssText.includes('zoom')).toBeTruthy();
      // transform:scale should NOT be present
      expect(style.transform).toBeFalsy();
    });
  });

  test('slides have data-pptx-slide attribute for CSS scoping', async () => {
    render(<PptxViewer filePath={testPath} />);
    await waitFor(() => {
      const allSlides = screen.getAllByTestId('pptx-slide');
      allSlides.forEach((slide) => {
        expect(slide).toHaveAttribute('data-pptx-slide');
      });
    });
  });

  test('slide wrapper has no explicit height constraint', async () => {
    render(<PptxViewer filePath={testPath} />);
    await waitFor(() => {
      const allSlides = screen.getAllByTestId('pptx-slide');
      // Parent wrapper should not have inline height
      const wrapper = allSlides[0].parentElement;
      expect(wrapper?.style.height).toBeFalsy();
    });
  });

  test('does not set explicit width/height on slide wrapper (library HTML dictates size)', async () => {
    const realisticSlides = [
      '<div class="slide" style="position: relative; width: 1280px; height: 720px; overflow: hidden; background-color: #fff;"><div style="position:absolute; left:50px; top:50px;">Slide 1</div></div>',
      '<div class="slide" style="position: relative; width: 1280px; height: 720px; overflow: hidden; background-color: #fff;"><div style="position:absolute; left:50px; top:50px;">Slide 2</div></div>',
    ];
    mockPptxToHtml.mockResolvedValue(realisticSlides);
    render(<PptxViewer filePath={testPath} />);
    await waitFor(() => {
      const slide = screen.getAllByTestId('pptx-slide')[0];
      // Wrapper should NOT have explicit width/height — the inner .slide div handles that
      expect(slide.style.width).toBeFalsy();
      expect(slide.style.height).toBeFalsy();
      // But zoom should still be present for scaling
      expect(slide.style.zoom || slide.style.cssText.includes('zoom')).toBeTruthy();
    });
  });

  test('renders library slide content including inner .slide div dimensions', async () => {
    const realisticSlides = [
      '<div class="slide" style="position: relative; width: 1280px; height: 720px; overflow: hidden;"><div>Content</div></div>',
    ];
    mockPptxToHtml.mockResolvedValue(realisticSlides);
    render(<PptxViewer filePath={testPath} />);
    await waitFor(() => {
      const slide = screen.getAllByTestId('pptx-slide')[0];
      // The inner .slide div from the library should be present with its own dimensions
      const innerSlide = slide.querySelector('.slide') as HTMLElement;
      expect(innerSlide).toBeTruthy();
      expect(innerSlide?.style.width).toBe('1280px');
      expect(innerSlide?.style.height).toBe('720px');
    });
  });
});

describe('parseSlideDimensions', () => {
  test('extracts width and height from slide div', () => {
    const html =
      '<div class="slide" style="position: relative; width: 1280px; height: 720px; overflow: hidden;">';
    expect(parseSlideDimensions(html)).toEqual({ width: 1280, height: 720 });
  });

  test('returns null for HTML without .slide class', () => {
    expect(parseSlideDimensions('<div>plain content</div>')).toBeNull();
  });

  test('handles decimal dimensions', () => {
    const html = '<div class="slide" style="width: 1280.5px; height: 720.25px;">';
    expect(parseSlideDimensions(html)).toEqual({ width: 1280.5, height: 720.25 });
  });

  test('returns null for zero dimensions', () => {
    const html = '<div class="slide" style="width: 0px; height: 0px;">';
    expect(parseSlideDimensions(html)).toBeNull();
  });

  test('does not match min-width or max-width', () => {
    const html = '<div class="slide" style="min-width: 500px; max-width: 1500px; height: 720px;">';
    // No plain "width:" match → returns null
    expect(parseSlideDimensions(html)).toBeNull();
  });
});
