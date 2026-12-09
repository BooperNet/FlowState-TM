import { useCallback, type MutableRefObject } from 'react';
import type { ThreatModel } from '../types/threatModel';
import { parseYaml } from '../utils/yamlParser';

interface UseModelLoaderOptions {
  buildNodesAndEdges: (model: ThreatModel) => { nodes: any[]; edges: any[] };
  setYamlSource: (content: string, model: ThreatModel) => void;
  setThreatModel: (model: ThreatModel | null) => void;
  setNodes: (nodes: any[] | ((prev: any[]) => any[])) => void;
  setEdges: (edges: any[] | ((prev: any[]) => any[])) => void;
  clearHistory: () => void;
  pendingFitViewRef: MutableRefObject<boolean>;
}

export function useModelLoader({
  buildNodesAndEdges,
  setYamlSource,
  setThreatModel,
  setNodes,
  setEdges,
  clearHistory,
  pendingFitViewRef,
}: UseModelLoaderOptions) {
  /**
   * Replace the editor contents with `content` (initial load, newer server
   * version, latest from GitHub): rebuild the diagram, reset undo history, and
   * fit the view.
   */
  const loadFromContent = useCallback((content: string) => {
    const model = parseYaml(content);
    setYamlSource(content, model);
    setThreatModel(model);
    const { nodes, edges } = buildNodesAndEdges(model);
    setNodes(nodes);
    setEdges(edges);
    clearHistory();
    pendingFitViewRef.current = true;
  }, [buildNodesAndEdges, clearHistory, setYamlSource, setThreatModel, setNodes, setEdges, pendingFitViewRef]);

  /**
   * Apply manual YAML edits: update the diagram but keep undo history and the
   * viewport (the user is actively editing). The YAML text is then regenerated
   * from the model, like after any other edit.
   */
  const loadFromYamlUpdate = useCallback((updatedModel: ThreatModel) => {
    setThreatModel(updatedModel);
    const { nodes, edges } = buildNodesAndEdges(updatedModel);
    setNodes(nodes);
    setEdges(edges);
  }, [buildNodesAndEdges, setThreatModel, setNodes, setEdges]);

  return { loadFromContent, loadFromYamlUpdate };
}
