import React, { useState, useCallback, useEffect, useRef, useMemo, Suspense, lazy } from 'react';
import { Shapes, Sparkles } from 'lucide-react';

import '@xyflow/react/dist/style.css';
import '../App.css';
import { TablesPanel } from './tables/TablesPanel';
import type { TablesPanelHandle, TableCallbacks } from './tables/TablesPanel';
import type { YamlEditorRef } from './YamlEditor';
import { ModalLayer } from './modals/ModalLayer';
import type { ModalLayerHandle } from './modals/ModalLayer';
import { ResizeDivider } from './layout/ResizeDivider';
import { TabPanelHeader, TabPanelHeaderContent } from './layout/TabPanelHeader';
import './layout/TabPanel.css';
import { useTabLayout } from '../hooks/useTabLayout';
import { DndContext, DragOverlay, closestCenter } from '@dnd-kit/core';
import { SortableContext, horizontalListSortingStrategy } from '@dnd-kit/sortable';
import { useGitHubIntegration } from '../integrations/github/hooks/useGitHubIntegration';
import type { ModelDetail } from '@shared/api';

import { useToast } from '../contexts/ToastContext';
import { hasYamlComments } from '../utils/yamlParser';
// Lazy load YamlEditor and its heavy dependencies (syntax-highlighter)
const YamlEditor = lazy(() => import('./YamlEditor'));
// Tutorials pull in the markdown pipeline; load it only when the tab is opened.
const TutorialPanel = lazy(() => import('./tutorials/TutorialPanel'));
// The chat pulls in the markdown pipeline too.
const AssistantPanel = lazy(() => import('./assistant/AssistantPanel'));
import { CanvasPanel } from './canvas/CanvasPanel';
import type { CanvasPanelHandle } from './canvas/CanvasPanel';
import { Navbar } from './navbar/Navbar';
import { transformThreatModel } from '../utils/flowTransformer';
import { addCallbacksToNodesAndEdges } from '../utils/nodeEdgeCallbackBuilder';
import { useExportActions } from '../hooks/useExportActions';
import { useThreatModelState } from '../hooks/useThreatModelState';
import { useKeyboardShortcuts } from '../hooks/useKeyboardShortcuts';
import { useGitHubOperations } from '../integrations/github/hooks/useGitHubOperations';
import { useModelLoader } from '../hooks/useModelLoader';
import { useEntityOperations } from '../hooks/useEntityOperations';
import { useTabDragDrop } from '../hooks/useTabDragDrop';
import { useModelPersistence } from '../hooks/useModelPersistence';
import { useModelActions } from '../hooks/useModelActions';
import { duplicateModel, createModel } from '../api/models';
import { errorMessage } from '../api/http';
import { initialDarkMode } from '../App';
import type { ThreatModel } from '../types/threatModel';
import { usePendingChanges } from '../hooks/usePendingChanges';
import { useAssistant } from '../hooks/useAssistant';
import { ChangeMarksContext } from '../contexts/ChangeMarksContext';

export interface ThreatModelEditorProps {
  /** The server model to edit. The editor is keyed by its id. */
  model: ModelDetail;
}

export default function ThreatModelEditor({ model }: ThreatModelEditorProps): React.JSX.Element {
  // Use state management hook
  const {
    nodes,
    edges,
    threatModel,
    yamlContent,
    isDraggingEdge,
    isDraggingNode,
    isEditingMode,
    setNodes,
    setEdges,
    setThreatModel,
    setYamlSource,
    setIsDraggingEdge,
    setIsDraggingNode,
    setIsEditingMode,
    threatModelRef,
    nodesRef,
    edgesRef,
    arrowKeyMovedNodesRef,
    canUndo,
    canRedo,
    undo,
    redo,
    clearHistory,
    recordState,
    handleAssetNameChange,
    handleAssetDescriptionChange,
    handleThreatNameChange,
    handleThreatDescriptionChange,
    handleThreatStatusChange,
    handleThreatStatusLinkChange,
    handleThreatStatusNoteChange,
    handleControlNameChange,
    handleControlDescriptionChange,
    handleControlStatusChange,
    handleControlStatusLinkChange,
    handleControlStatusNoteChange,
    handleThreatAffectedComponentsChange,
    handleThreatAffectedDataFlowsChange,
    handleThreatAffectedAssetsChange,
    handleControlMitigatesChange,
    handleControlImplementedInChange,
    handleComponentNameChange,
    handleComponentTypeChange,
    handleComponentColorChange,
    handleComponentDescriptionChange,
    handleComponentAssetsChange,
    handleBoundaryNameChange,
    handleBoundaryDescriptionChange,
    handleBoundaryResizeEnd,
    handleDataFlowLabelChange,
    handleDataFlowDirectionChange,
    handleToggleDirectionAndReverse,
    handleThreatModelNameChange,
    handleThreatModelDescriptionChange,
    handleParticipantsChange,
    handleReorderAssets,
    handleReorderComponents,
    handleReorderThreats,
    handleReorderControls,
  } = useThreatModelState();

  // GitHub integration hook
  const {
    domain: githubDomain,
    githubMetadata,
    isConnectModalOpen,
    isSettingsModalOpen,
    connectAction,
    connectError,
    isConnecting,
    setDomain: setGitHubDomain,
    setGitHubMetadata,
    closeConnectModal,
    openSettingsModal,
    closeSettingsModal,
    startConnect,
    requireConnection,
    invalidateCredentials,
  } = useGitHubIntegration(model.github);

  // Local UI state
  const [isDarkMode, setIsDarkMode] = useState(initialDarkMode);

  // Tab layout system
  const contentWrapperRef = useRef<HTMLDivElement>(null);
  const {
    tabs,
    tabWidths,
    canAddTab,
    addTab,
    removeTab,
    changeTabView,
    reorderTabs,
    resizeTabs,
    openOrSwitchToView,
  } = useTabLayout(contentWrapperRef);

  // Tab drag-and-drop
  const {
    dndSensors,
    activeDragTab,
    dropIndicatorLeft,
    handleDragStart,
    handleDragOver,
    handleDragEnd,
    handleDragCancel,
  } = useTabDragDrop({ tabs, tabWidths, reorderTabs });

  const [isSelecting, setIsSelecting] = useState(false);
  const [canvasCreationPhase, setCanvasCreationPhase] = useState<string>('idle');
  const canvasPanelRef = useRef<CanvasPanelHandle>(null);
  const modalLayerRef = useRef<ModalLayerHandle>(null);
  const yamlEditorRef = useRef<YamlEditorRef>(null);
  const tablesPanelRef = useRef<TablesPanelHandle>(null);
  const reactFlowWrapperRef = useRef<HTMLDivElement>(null);
  const mousePositionRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const reactFlowInstanceRef = useRef<any>(null);
  const pendingFitViewRef = useRef(false);

  const { showToast } = useToast();
  const { openModel, createAndOpen } = useModelActions();

  // Entity operations (add/remove assets, threats, controls, components, boundaries, data flows)
  const {
    handleEditModeChange,
    handleSelectNode,
    justExitedEditModeRef,
    handleAddAsset,
    handleCreateAsset,
    handleRemoveAsset,
    handleAddThreat,
    handleRemoveThreat,
    handleCreateControl,
    handleAddControl,
    handleRemoveControl,
    handleRemoveDataFlow,
    handleAddComponent,
    handleRemoveComponent,
    handleAddBoundary,
    handleRemoveBoundary,
    updateBoundaryMemberships,
  } = useEntityOperations({
    threatModelRef,
    nodesRef,
    edgesRef,
    setThreatModel,
    setNodes,
    setEdges,
    recordState,
    isEditingMode,
    setIsEditingMode,
    reactFlowInstanceRef,
    reactFlowWrapperRef,
    handleComponentNameChange,
    handleComponentTypeChange,
    handleComponentColorChange,
    handleComponentDescriptionChange,
    handleComponentAssetsChange,
    handleBoundaryNameChange,
    handleBoundaryResizeEnd,
  });

  // Server persistence: autosave, version conflicts, newer versions from other tabs
  const reloadRef = useRef<(current: ModelDetail) => void>(() => {});
  const [loaded, setLoaded] = useState(false);
  const persistence = useModelPersistence({
    modelId: model.id,
    initial: model,
    yamlContent,
    githubMetadata,
    enabled: loaded,
    onConflict: useCallback((current: ModelDetail) => modalLayerRef.current?.showSaveConflict(current), []),
    onRemoteUpdate: useCallback((current: ModelDetail) => reloadRef.current(current), []),
    onSaveError: useCallback((message: string) => showToast(`Autosave failed: ${message}`, 'error'), [showToast]),
  });

  // Use export actions hook (wraps useDiagramExport + clipboard/toast logic)
  const {
    captureDiagram,
    handleDownloadFolderClick,
    handleCopyToConfluenceClick,
    handleCopyDiagramToClipboardClick,
    handleCopyAsYamlClick,
    handleCopyAsMarkdownClick,
    handleGenerateShareLink,
    handleDownloadYamlClick,
  } = useExportActions({ modelId: model.id, flush: persistence.flush, threatModel, yamlContent, isDarkMode, githubMetadata, yamlEditorRef, showToast });

  // After loading a new file, fit the canvas to show all nodes once they render
  useEffect(() => {
    if (pendingFitViewRef.current && nodes.length > 0 && reactFlowInstanceRef.current) {
      pendingFitViewRef.current = false;
      requestAnimationFrame(() => {
        reactFlowInstanceRef.current?.fitView({ padding: 0.2, duration: 400 });
      });
    }
  }, [nodes]);

  // Apply dark mode to document
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', isDarkMode ? 'dark' : 'light');
    localStorage.setItem('darkMode', JSON.stringify(isDarkMode));
  }, [isDarkMode]);

  // Sync YAML content to editor ref after state updates. `yamlEditorSync`
  // also forces a refresh after Apply when the text itself didn't change
  // (e.g. only comments were added), so the editor shows what is saved.
  const [yamlEditorSync, setYamlEditorSync] = useState(0);
  useEffect(() => {
    if (yamlEditorRef.current) {
      yamlEditorRef.current.setContent(yamlContent);
    }
  }, [yamlContent, yamlEditorSync]);

  // Update all node availableAssets when threat model assets change
  useEffect(() => {
    if (!threatModel) return;
    
    const availableAssets = threatModel.assets?.map(a => ({ ref: a.ref, name: a.name })) || [];
    
    setNodes((prevNodes) =>
      prevNodes.map((node) => {
        if (node.type === 'threatModelNode') {
          return {
            ...node,
            data: {
              ...node.data,
              availableAssets,
            },
          };
        }
        return node;
      })
    );
  }, [threatModel?.assets, setNodes]);

  // Stable wrapper that transforms a model into nodes+edges with all callbacks attached.
  const buildNodesAndEdges = useCallback(
    (model: ThreatModel) => {
      const { nodes: transformedNodes, edges: transformedEdges } = transformThreatModel(model, handleDataFlowLabelChange);
      return addCallbacksToNodesAndEdges(transformedNodes, transformedEdges, model, {
        handleComponentNameChange,
        handleEditModeChange,
        handleComponentTypeChange,
        handleComponentColorChange,
        handleComponentDescriptionChange,
        handleComponentAssetsChange,
        handleCreateAsset,
        handleSelectNode,
        handleBoundaryNameChange,
        handleBoundaryResizeEnd,
        handleDataFlowLabelChange,
        handleDataFlowDirectionChange,
        handleToggleDirectionAndReverse,
      });
    },
    [handleComponentNameChange, handleEditModeChange, handleComponentTypeChange, handleComponentColorChange, handleComponentDescriptionChange, handleComponentAssetsChange, handleCreateAsset, handleSelectNode, handleBoundaryNameChange, handleBoundaryResizeEnd, handleDataFlowLabelChange, handleDataFlowDirectionChange, handleToggleDirectionAndReverse],
  );

  // Model loading: centralised load-from-content and YAML-update helpers
  const { loadFromContent, loadFromYamlUpdate } = useModelLoader({
    buildNodesAndEdges,
    setYamlSource,
    setThreatModel,
    setNodes,
    setEdges,
    clearHistory,
    pendingFitViewRef,
  });

  // Assistant: proposals are applied as pending changes the other tabs highlight.
  const pendingChanges = usePendingChanges({
    threatModel,
    threatModelRef,
    applyModel: loadFromYamlUpdate,
    recordState,
    showToast,
  });
  const yamlContentRef = useRef(yamlContent);
  yamlContentRef.current = yamlContent;
  const assistant = useAssistant({
    modelId: model.id,
    snapshot: useCallback(
      () => (threatModelRef.current ? { yaml: yamlContentRef.current, model: threatModelRef.current } : null),
      [threatModelRef],
    ),
    onProposal: pendingChanges.applyProposal,
  });
  const clearPendingChanges = pendingChanges.accept;

  // Load the model once on mount (the editor is re-mounted per model id).
  const [loadError, setLoadError] = useState<string | null>(null);
  const loadedRef = useRef(false);
  useEffect(() => {
    if (loadedRef.current) return;
    loadedRef.current = true;
    try {
      loadFromContent(model.content);
      setLoaded(true);
      if (hasYamlComments(model.content)) {
        showToast('This file has YAML comments. They will be removed when you change the model.', 'info');
      }
    } catch (err) {
      setLoadError(errorMessage(err, 'This model could not be parsed.'));
    }
  }, [loadFromContent, model.content, showToast]);

  /** Apply edits from the YAML tab; the text is then regenerated from the model. */
  const handleYamlApply = useCallback((updatedModel: ThreatModel, text: string) => {
    loadFromYamlUpdate(updatedModel);
    setYamlEditorSync((n) => n + 1);
    if (hasYamlComments(text)) {
      showToast('YAML comments are not kept. The YAML is generated from the model.', 'warning');
    }
  }, [loadFromYamlUpdate, showToast]);

  /** Adopt a newer server version (another tab saved, or the user chose it in a conflict). */
  reloadRef.current = (current: ModelDetail) => {
    clearPendingChanges();
    persistence.markSynced(current);
    setGitHubMetadata(current.github);
    loadFromContent(current.content);
    showToast('Loaded the newer version saved elsewhere', 'info');
  };

  const handleQuickSave = useCallback(async () => {
    if (await persistence.flush()) showToast('Saved', 'success');
  }, [persistence, showToast]);
  const quickSaveRef = useRef(handleQuickSave);
  quickSaveRef.current = handleQuickSave;

  const handleSaveAsCopy = useCallback(async () => {
    const name = prompt('Name for the copy:', `${threatModel?.name || 'Untitled'} (copy)`);
    if (!name) return;
    try {
      await persistence.flush();
      const copy = await duplicateModel(model.id, name);
      openModel(copy.id);
    } catch (err) {
      showToast(`Failed to copy: ${errorMessage(err)}`, 'error');
    }
  }, [model.id, threatModel?.name, persistence, openModel, showToast]);

  // Keyboard shortcuts  // Keyboard shortcuts (undo/redo, save, section toggles, edit mode, arrow keys, 1-4 creation)
  useKeyboardShortcuts({
    undo,
    redo,
    nodes,
    edges,
    setNodes,
    setEdges,
    creationPhase: canvasCreationPhase,
    isEditingMode,
    arrowKeyMovedNodesRef,
    quickSaveRef,
    mousePositionRef,
    reactFlowInstanceRef,
    toggleAllSections: () => { tablesPanelRef.current?.toggleAllSections(); },
    handleAddComponent,
    handleAddBoundary,
    handleCopySelection: () => { canvasPanelRef.current?.handleCopySelection(); },
    handlePasteSelection: () => { canvasPanelRef.current?.handlePasteSelection(); },
  });



  // GitHub operations (commit, sync)
  const {
    showCommitModal,
    showSyncModal,
    syncResult,
    handleCommitToGitHub,
    handleCommitModalClose,
    handleCommit,
    getCommitApiClient,
    handleSyncWithGitHub,
    handleSyncModalConfirm,
    handleSyncModalCancel,
  } = useGitHubOperations({
    modelId: model.id,
    yamlContent,
    threatModel,
    githubDomain,
    githubMetadata,
    setGitHubMetadata,
    setThreatModel,
    loadFromContent,
    requireConnection,
    invalidateCredentials,
    closeSettingsModal,
    captureDiagram,
    persistence,
    showToast,
  });

  // Save-conflict resolutions
  const conflictHandlers = useMemo(() => ({
    keepMine: (current: ModelDetail) => {
      void persistence.overwriteServer(current.version);
    },
    loadServer: (current: ModelDetail) => {
      clearPendingChanges();
      persistence.markSynced(current);
      setGitHubMetadata(current.github);
      loadFromContent(current.content);
    },
    saveCopy: async () => {
      try {
        const copy = await createModel(yamlContent, githubMetadata);
        openModel(copy.id);
        showToast('Your version was saved as a new model', 'success');
      } catch (err) {
        showToast(`Failed to save a copy: ${errorMessage(err)}`, 'error');
      }
    },
  }), [persistence, setGitHubMetadata, loadFromContent, yamlContent, githubMetadata, openModel, showToast, clearPendingChanges]);

  // Bundle all table manipulation callbacks into a single object to keep the JSX clean.
  // useMemo ensures the object identity is stable unless a callback reference actually changes.
  const tableCallbacks: TableCallbacks = useMemo(() => ({
    onThreatModelNameChange: handleThreatModelNameChange,
    onThreatModelDescriptionChange: handleThreatModelDescriptionChange,
    onParticipantsChange: handleParticipantsChange,
    onComponentNameChange: handleComponentNameChange,
    onComponentTypeChange: handleComponentTypeChange,
    onComponentDescriptionChange: handleComponentDescriptionChange,
    onComponentAssetsChange: handleComponentAssetsChange,
    onCreateAsset: handleCreateAsset,
    onRemoveComponent: handleRemoveComponent,
    onAddComponent: (componentType) => handleAddComponent(componentType),
    onReorderComponents: handleReorderComponents,
    onAssetNameChange: handleAssetNameChange,
    onAssetDescriptionChange: handleAssetDescriptionChange,
    onRemoveAsset: handleRemoveAsset,
    onAddAsset: handleAddAsset,
    onReorderAssets: handleReorderAssets,
    onBoundaryNameChange: handleBoundaryNameChange,
    onBoundaryDescriptionChange: handleBoundaryDescriptionChange,
    onDataFlowDirectionChange: handleDataFlowDirectionChange,
    onDataFlowLabelChange: handleDataFlowLabelChange,
    onRemoveBoundary: handleRemoveBoundary,
    onRemoveDataFlow: handleRemoveDataFlow,
    onThreatNameChange: handleThreatNameChange,
    onThreatDescriptionChange: handleThreatDescriptionChange,
    onThreatAffectedComponentsChange: handleThreatAffectedComponentsChange,
    onThreatAffectedDataFlowsChange: handleThreatAffectedDataFlowsChange,
    onThreatAffectedAssetsChange: handleThreatAffectedAssetsChange,
    onThreatStatusChange: handleThreatStatusChange,
    onThreatStatusLinkChange: handleThreatStatusLinkChange,
    onThreatStatusNoteChange: handleThreatStatusNoteChange,
    onControlMitigatesChange: handleControlMitigatesChange,
    onCreateControl: handleCreateControl,
    onRemoveThreat: handleRemoveThreat,
    onAddThreat: handleAddThreat,
    onReorderThreats: handleReorderThreats,
    onControlNameChange: handleControlNameChange,
    onControlDescriptionChange: handleControlDescriptionChange,
    onControlStatusChange: handleControlStatusChange,
    onControlStatusLinkChange: handleControlStatusLinkChange,
    onControlStatusNoteChange: handleControlStatusNoteChange,
    onControlImplementedInChange: handleControlImplementedInChange,
    onRemoveControl: handleRemoveControl,
    onAddControl: handleAddControl,
    onReorderControls: handleReorderControls,
  }), [
    handleThreatModelNameChange, handleThreatModelDescriptionChange, handleParticipantsChange,
    handleComponentNameChange, handleComponentTypeChange, handleComponentDescriptionChange,
    handleComponentAssetsChange, handleCreateAsset, handleRemoveComponent, handleAddComponent,
    handleReorderComponents, handleAssetNameChange, handleAssetDescriptionChange, handleRemoveAsset,
    handleAddAsset, handleReorderAssets, handleBoundaryNameChange, handleBoundaryDescriptionChange,
    handleDataFlowDirectionChange, handleDataFlowLabelChange, handleRemoveBoundary, handleRemoveDataFlow,
    handleThreatNameChange, handleThreatDescriptionChange, handleThreatAffectedComponentsChange,
    handleThreatAffectedDataFlowsChange, handleThreatAffectedAssetsChange, handleThreatStatusChange,
    handleThreatStatusLinkChange, handleThreatStatusNoteChange, handleControlMitigatesChange,
    handleCreateControl, handleRemoveThreat, handleAddThreat, handleReorderThreats,
    handleControlNameChange, handleControlDescriptionChange, handleControlStatusChange,
    handleControlStatusLinkChange, handleControlStatusNoteChange, handleControlImplementedInChange,
    handleRemoveControl, handleAddControl, handleReorderControls,
  ]);

  if (loadError) {
    return (
      <div className="app-loading" role="alert">
        <div style={{ color: '#dc2626', textAlign: 'center' }}>
          <div style={{ fontWeight: 'bold', marginBottom: '8px' }}>This model could not be opened</div>
          <div>{loadError}</div>
        </div>
      </div>
    );
  }

  return (
    <ChangeMarksContext.Provider value={pendingChanges.marks}>
    <div className={`app-container ${isSelecting ? 'selecting' : ''}`}>
      <Navbar
        isDarkMode={isDarkMode}
        canUndo={canUndo}
        canRedo={canRedo}
        saveStatus={persistence.status}
        lastSavedAt={persistence.lastSavedAt}
        saveError={persistence.errorMessage}
        githubMetadata={githubMetadata}
        onCopyToConfluence={handleCopyToConfluenceClick}
        onCopyDiagramToClipboard={handleCopyDiagramToClipboardClick}
        onCopyAsYaml={handleCopyAsYamlClick}
        onCopyAsMarkdown={handleCopyAsMarkdownClick}
        onUndo={undo}
        onRedo={redo}
        onNewThreatModel={(source) => modalLayerRef.current?.openNewModelFlow(source)}
        onQuickSave={handleQuickSave}
        onSaveAsCopy={handleSaveAsCopy}
        onDownloadYaml={handleDownloadYamlClick}
        onCommitToGitHub={handleCommitToGitHub}
        onDownloadFolder={handleDownloadFolderClick}
        onDarkModeToggle={() => setIsDarkMode(!isDarkMode)}
        onGitHubSettingsClick={openSettingsModal}
        onGenerateShareLink={handleGenerateShareLink}
        onOpenTutorials={() => openOrSwitchToView('tutorials')}
      />

      <DndContext sensors={dndSensors} collisionDetection={closestCenter} onDragStart={handleDragStart} onDragOver={handleDragOver} onDragEnd={handleDragEnd} onDragCancel={handleDragCancel}>
      <div className="content-wrapper" ref={contentWrapperRef}>
        <SortableContext items={tabs.map((t) => t.id)} strategy={horizontalListSortingStrategy}>
        {tabs.map((tab, i) => {
          const isFirstTables = tab.view === 'tables' && tabs.findIndex(t => t.view === 'tables') === i;
          const isFirstYaml = tab.view === 'yaml' && tabs.findIndex(t => t.view === 'yaml') === i;
          const isFirstCanvas = tab.view === 'canvas' && tabs.findIndex(t => t.view === 'canvas') === i;
          const isFirstAssistant = tab.view === 'assistant' && tabs.findIndex(t => t.view === 'assistant') === i;

          return (
            <React.Fragment key={tab.id}>
              <div
                className="tab-panel"
                data-view={tab.view}
                style={{ width: `${tabWidths[i]}%` }}
              >
                <TabPanelHeader
                  tab={tab}
                  tabCount={tabs.length}
                  canAddTab={canAddTab}
                  onAddTab={addTab}
                  onRemoveTab={removeTab}
                  onChangeView={changeTabView}
                />

                {/* Tables view */}
                {tab.view === 'tables' && (
                  <TablesPanel
                    ref={isFirstTables ? tablesPanelRef : undefined}
                    threatModel={threatModel}
                    githubMetadata={githubMetadata ?? undefined}
                    isFirstTables={isFirstTables}
                    callbacks={tableCallbacks}
                  />
                )}

                {/* YAML view */}
                {tab.view === 'yaml' && (
                  <div className="tab-panel-yaml">
                    {yamlContent && (
                      <Suspense fallback={
                        <div style={{ 
                          display: 'flex', 
                          alignItems: 'center', 
                          justifyContent: 'center', 
                          height: '100%',
                          width: '100%',
                          color: 'var(--text-secondary)'
                        }}>
                          Loading YAML editor...
                        </div>
                      }>
                        <YamlEditor 
                          ref={isFirstYaml ? yamlEditorRef : undefined}
                          initialContent={yamlContent}
                          onUpdate={handleYamlApply}
                        />
                      </Suspense>
                    )}
                  </div>
                )}

                {/* Canvas view */}
                {tab.view === 'canvas' && isFirstCanvas && (
                  <CanvasPanel
                    ref={canvasPanelRef}
                    nodes={nodes}
                    edges={edges}
                    threatModel={threatModel}
                    isDarkMode={isDarkMode}
                    isDraggingEdge={isDraggingEdge}
                    isDraggingNode={isDraggingNode}
                    isEditingMode={isEditingMode}
                    setNodes={setNodes}
                    setEdges={setEdges}
                    setThreatModel={setThreatModel}
                    setIsDraggingEdge={setIsDraggingEdge}
                    setIsDraggingNode={setIsDraggingNode}
                    setIsEditingMode={setIsEditingMode}
                    setIsSelecting={setIsSelecting}
                    threatModelRef={threatModelRef}
                    nodesRef={nodesRef}
                    edgesRef={edgesRef}
                    arrowKeyMovedNodesRef={arrowKeyMovedNodesRef}
                    reactFlowInstanceRef={reactFlowInstanceRef}
                    reactFlowWrapperRef={reactFlowWrapperRef}
                    mousePositionRef={mousePositionRef}
                    justExitedEditModeRef={justExitedEditModeRef}
                    updateBoundaryMemberships={updateBoundaryMemberships}
                    recordState={recordState}
                    showToast={showToast}
                    handleComponentNameChange={handleComponentNameChange}
                    handleEditModeChange={handleEditModeChange}
                    handleComponentTypeChange={handleComponentTypeChange}
                    handleComponentColorChange={handleComponentColorChange}
                    handleComponentDescriptionChange={handleComponentDescriptionChange}
                    handleComponentAssetsChange={handleComponentAssetsChange}
                    handleCreateAsset={handleCreateAsset}
                    handleSelectNode={handleSelectNode}
                    handleBoundaryNameChange={handleBoundaryNameChange}
                    handleBoundaryResizeEnd={handleBoundaryResizeEnd}
                    handleDataFlowLabelChange={handleDataFlowLabelChange}
                    handleDataFlowDirectionChange={handleDataFlowDirectionChange}
                    handleToggleDirectionAndReverse={handleToggleDirectionAndReverse}
                    onAddComponent={handleAddComponent}
                    onAddBoundary={handleAddBoundary}
                    onCreationPhaseChange={setCanvasCreationPhase}
                  />
                )}

                {/* Canvas placeholder for duplicate canvas tabs */}
                {tab.view === 'canvas' && !isFirstCanvas && (
                  <div className="tab-panel-canvas-placeholder">
                    <Shapes size={16} />
                    <span>Canvas is shown in another tab</span>
                  </div>
                )}

                {/* Assistant view (one live instance; duplicates show a placeholder) */}
                {tab.view === 'assistant' && isFirstAssistant && (
                  <Suspense fallback={null}>
                    <AssistantPanel assistant={assistant} pending={pendingChanges} />
                  </Suspense>
                )}
                {tab.view === 'assistant' && !isFirstAssistant && (
                  <div className="tab-panel-canvas-placeholder">
                    <Sparkles size={16} />
                    <span>The assistant is shown in another tab</span>
                  </div>
                )}

                {/* Tutorials view */}
                {tab.view === 'tutorials' && (
                  <Suspense fallback={null}>
                    <TutorialPanel />
                  </Suspense>
                )}
              </div>

              {/* Resize divider between tabs */}
              {i < tabs.length - 1 && (
                <ResizeDivider
                  dividerIndex={i}
                  onResizeTab={resizeTabs}
                />
              )}
            </React.Fragment>
          );
        })}
        </SortableContext>
        {dropIndicatorLeft !== null && (
          <div className="tab-drop-indicator" style={{ left: dropIndicatorLeft }} />
        )}
      </div>
      <DragOverlay dropAnimation={null}>
        {activeDragTab ? (
          <div className="tab-panel-header tab-panel-header--overlay">
            <TabPanelHeaderContent
              tab={activeDragTab}
              showDragHandle
            />
          </div>
        ) : null}
      </DragOverlay>
      </DndContext>

      <ModalLayer
        ref={modalLayerRef}
        currentModelId={model.id}
        flush={persistence.flush}
        onCreateModel={createAndOpen}
        onOpenModel={openModel}
        conflictHandlers={conflictHandlers}
        showToast={showToast}
        isConnectModalOpen={isConnectModalOpen}
        connectAction={connectAction}
        githubDomain={githubDomain}
        onStartConnect={startConnect}
        onCloseConnectModal={closeConnectModal}
        onChangeDomain={setGitHubDomain}
        isConnecting={isConnecting}
        connectError={connectError}
        isSettingsModalOpen={isSettingsModalOpen}
        githubMetadata={githubMetadata}
        onCloseSettingsModal={closeSettingsModal}
        onCredentialsChanged={invalidateCredentials}
        onSyncWithGitHub={githubMetadata ? handleSyncWithGitHub : undefined}
        showSyncModal={showSyncModal}
        syncResult={syncResult}
        onSyncModalConfirm={handleSyncModalConfirm}
        onSyncModalCancel={handleSyncModalCancel}
        canUndoForSync={canUndo}
        showCommitModal={showCommitModal}
        getCommitApiClient={getCommitApiClient}
        onCommitModalClose={handleCommitModalClose}
        onCommit={handleCommit}
        requireConnection={requireConnection}
        isDarkMode={isDarkMode}
        onDarkModeChange={setIsDarkMode}
        onGenerateShareLink={handleGenerateShareLink}
        threatModel={threatModel}
      />
    </div>
    </ChangeMarksContext.Provider>
  );
}
