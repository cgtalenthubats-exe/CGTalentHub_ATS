declare module 'd3-org-chart' {
    export class OrgChart<T = any> {
        constructor()
        container(selector: string | HTMLElement): this
        data(data: T[]): this
        nodeId(fn: (d: T) => string): this
        parentNodeId(fn: (d: T) => string | undefined): this
        nodeWidth(fn: (d: any) => number): this
        nodeHeight(fn: (d: any) => number): this
        layout(value: 'top' | 'left' | 'right' | 'bottom'): this
        layoutBindings(): any
        layoutBindings(value: any): this
        compact(value: boolean): this
        compactMarginPair(fn: (d: any) => number): this
        compactMarginBetween(fn: (d: any) => number): this
        childrenMargin(fn: (d: any) => number): this
        linkYOffset(offset: number): this
        neighbourMargin(fn: (d: any, d2: any) => number): this
        siblingsMargin(fn: (d: any) => number): this
        initialExpandLevel(value: number): this
        svgHeight(value: number): this
        svgWidth(value: number): this
        nodeContent(fn: (d: any) => string): this
        buttonContent(fn: (d: { node: any; state: any }) => string): this
        nodeButtonWidth(fn: (d: any) => number): this
        nodeButtonHeight(fn: (d: any) => number): this
        nodeButtonX(fn: (d: any) => number): this
        nodeButtonY(fn: (d: any) => number): this
        linkUpdate(fn: (this: SVGPathElement, d: any, i: number, arr: ArrayLike<SVGPathElement>) => void): this
        diagonal(fn: (s: any, t: any, m: any, offsets?: { sy?: number }) => string): this
        onNodeClick(fn: (d: any) => void): this
        render(): this
        fit(opts?: { animate?: boolean; nodes?: any[]; scale?: boolean; onCompleted?: () => void }): this
        expandAll(): this
        collapseAll(): this
        setExpanded(id: string, expanded?: boolean): this
        setHighlighted(id: string): this
        clearHighlighting(): this
        getChartState(): any
        zoomIn(): void
        zoomOut(): void
    }
}
