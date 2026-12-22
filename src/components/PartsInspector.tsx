import React, { useMemo, useState } from 'react';
import { Eye, EyeOff, Focus, RotateCcw, Scissors, Search } from 'lucide-react';
import type { PartInfo, PartOverride, RenderMode } from '../types/workbench';

interface PartsInspectorProps {
  parts: PartInfo[];
  globalRenderMode: RenderMode;
  selectedPartId: string | null;
  isolatedPartId: string | null;
  partOverrides: Record<string, PartOverride>;
  isSingleUploadedShell: boolean;
  onSelectPart: (partId: string | null) => void;
  onIsolatePart: (partId: string | null) => void;
  onUpdatePartOverride: (partId: string, patch: Partial<PartOverride>) => void;
  onResetPartTransform: (partId: string) => void;
  onShowAllParts: () => void;
  onBulkMode: (mode: RenderMode) => void;
  onAutoColorParts: () => void;
  onSliceSingleMesh: (axis: 'x' | 'y' | 'z', count: number) => void;
}

export const PartsInspector: React.FC<PartsInspectorProps> = ({
  parts,
  globalRenderMode,
  selectedPartId,
  isolatedPartId,
  partOverrides,
  isSingleUploadedShell,
  onSelectPart,
  onIsolatePart,
  onUpdatePartOverride,
  onResetPartTransform,
  onShowAllParts,
  onBulkMode,
  onAutoColorParts,
  onSliceSingleMesh,
}) => {
  const [query, setQuery] = useState('');

  const filteredParts = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return parts;
    return parts.filter((p) => p.name.toLowerCase().includes(q));
  }, [parts, query]);

  const hiddenCount = useMemo(
    () => parts.filter((p) => partOverrides[p.id]?.visible === false).length,
    [parts, partOverrides]
  );

  return (
    <section className="inspector-section parts-section">
      <div className="section-head">
        <div className="section-title-group">
          <h3 className="section-title">Parts</h3>
          <span className="subtle-meta">{parts.length}</span>
        </div>

        {(hiddenCount > 0 || isolatedPartId) && (
          <button type="button" className="text-link-btn" onClick={onShowAllParts}>
            Show all
          </button>
        )}
      </div>

      <div className="parts-bulk-row">
        <button type="button" className="soft-chip" onClick={() => onBulkMode('transparent')}>
          All Glass
        </button>
        <button type="button" className="soft-chip" onClick={() => onBulkMode('colored')}>
          All Colored
        </button>
        <button type="button" className="soft-chip" onClick={onAutoColorParts}>
          Auto-Color
        </button>
      </div>

      {isSingleUploadedShell && (
        <div className="slice-box">
          <span className="slice-label">
            <Scissors size={12} /> Single mesh — split into parts
          </span>
          <div className="slice-actions">
            <button type="button" className="soft-chip" onClick={() => onSliceSingleMesh('y', 5)}>
              5 Y-Layers
            </button>
            <button type="button" className="soft-chip" onClick={() => onSliceSingleMesh('x', 5)}>
              5 X-Slices
            </button>
            <button type="button" className="soft-chip" onClick={() => onSliceSingleMesh('z', 5)}>
              5 Z-Slices
            </button>
          </div>
        </div>
      )}

      {parts.length > 8 && (
        <div className="parts-search">
          <Search size={12} />
          <input
            type="text"
            placeholder="Filter parts..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      )}

      <div className="parts-scroll">
        {filteredParts.map((part) => {
          const ov = partOverrides[part.id];
          const isVisible = ov?.visible ?? true;
          const isSelected = selectedPartId === part.id;
          const isIsolated = isolatedPartId === part.id;
          const effectiveMode: RenderMode = ov?.renderMode ?? globalRenderMode;
          const currentColor = ov?.color ?? part.defaultColor;
          const hasOffset =
            Boolean(ov?.offset) &&
            (Math.abs(ov!.offset![0]) > 0.001 ||
              Math.abs(ov!.offset![1]) > 0.001 ||
              Math.abs(ov!.offset![2]) > 0.001);

          return (
            <div
              key={part.id}
              className={`part-item ${isSelected ? 'selected' : ''} ${!isVisible ? 'hidden-part' : ''}`}
              onClick={() => onSelectPart(isSelected ? null : part.id)}
            >
              <label
                className="swatch-picker"
                title="Change part color"
                onClick={(e) => e.stopPropagation()}
              >
                <span className="swatch-dot" style={{ background: currentColor }} />
                <input
                  type="color"
                  value={currentColor}
                  onChange={(e) => onUpdatePartOverride(part.id, { color: e.target.value })}
                />
              </label>

              <span className="part-label" title={part.name}>
                {part.name}
              </span>

              <div className="part-actions" onClick={(e) => e.stopPropagation()}>
                <button
                  type="button"
                  className="part-mode-pill"
                  title={
                    effectiveMode === 'transparent'
                      ? 'Switch this part to Colored'
                      : 'Switch this part to Transparent'
                  }
                  onClick={() =>
                    onUpdatePartOverride(part.id, {
                      renderMode: effectiveMode === 'transparent' ? 'colored' : 'transparent',
                    })
                  }
                >
                  {effectiveMode === 'transparent' ? 'Glass' : 'Solid'}
                </button>

                <button
                  type="button"
                  className={`ghost-icon-btn sm ${isIsolated ? 'active' : ''}`}
                  title={isIsolated ? 'Exit solo' : 'Solo this part'}
                  onClick={() => onIsolatePart(isIsolated ? null : part.id)}
                >
                  <Focus size={12} />
                </button>

                <button
                  type="button"
                  className={`ghost-icon-btn sm ${!isVisible ? 'off' : ''}`}
                  title={isVisible ? 'Hide part' : 'Show part'}
                  onClick={() => onUpdatePartOverride(part.id, { visible: !isVisible })}
                >
                  {isVisible ? <Eye size={12} /> : <EyeOff size={12} />}
                </button>

                {hasOffset && (
                  <button
                    type="button"
                    className="ghost-icon-btn sm"
                    title="Snap part back"
                    onClick={() => onResetPartTransform(part.id)}
                  >
                    <RotateCcw size={11} />
                  </button>
                )}
              </div>
            </div>
          );
        })}

        {filteredParts.length === 0 && (
          <div className="empty-parts">No matching parts.</div>
        )}
      </div>
    </section>
  );
};
