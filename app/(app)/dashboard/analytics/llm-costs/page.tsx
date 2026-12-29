'use client'

import dynamic from 'next/dynamic'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'

const LLMCostsCharts = dynamic(
  () => import('@/components/dashboard/llm-costs-charts').then((mod) => mod.LLMCostsCharts),
  {
    ssr: false,
    loading: () => (
      <div className="space-y-4" aria-busy="true" aria-label="Loading spending charts">
        <div className="h-[360px] w-full rounded-lg border border-border bg-muted/40 animate-pulse" />
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="h-[360px] w-full rounded-lg border border-border bg-muted/40 animate-pulse" />
          <div className="h-[360px] w-full rounded-lg border border-border bg-muted/40 animate-pulse" />
        </div>
      </div>
    ),
  }
)

const costsByModel = [
  { model: 'GPT-4', cost: 142.5 },
  { model: 'GPT-3.5', cost: 48.3 },
  { model: 'Embeddings', cost: 16.2 },
  { model: 'Other', cost: 5.0 },
]

const costsByDay = [
  { date: 'Day 1', cost: 24 },
  { date: 'Day 2', cost: 19 },
  { date: 'Day 3', cost: 28 },
  { date: 'Day 4', cost: 31 },
  { date: 'Day 5', cost: 26 },
  { date: 'Day 6', cost: 35 },
  { date: 'Day 7', cost: 44 },
]

const COLORS = ['#3b82f6', '#ef4444', '#f59e0b', '#10b981']

export default function LLMCostsPage(): React.JSX.Element {
  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">LLM Spending</h1>
        <p className="text-muted-foreground mt-2">
          Track LLM costs by model and usage patterns
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium">Total LLM Calls</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-3xl font-bold">2,847</div>
            <p className="text-xs text-muted-foreground mt-1">↑ 12% from last week</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium">Total Tokens</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-3xl font-bold">847.2k</div>
            <p className="text-xs text-muted-foreground mt-1">
              Input + output tokens this month
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium">Avg Cost/Call</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-3xl font-bold">$0.073</div>
            <p className="text-xs text-muted-foreground mt-1">↓ 3% from last month</p>
          </CardContent>
        </Card>
      </div>

      <LLMCostsCharts
        costsByDay={costsByDay}
        costsByModel={costsByModel}
        colors={COLORS}
      />
    </div>
  )
}
