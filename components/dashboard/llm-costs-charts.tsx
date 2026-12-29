'use client'

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
} from 'recharts'

export interface ModelCostDatum {
  model: string
  cost: number
}

export interface DailyCostDatum {
  date: string
  cost: number
}

interface LLMCostsChartsProps {
  costsByDay: DailyCostDatum[]
  costsByModel: ModelCostDatum[]
  colors: string[]
}

export function LLMCostsCharts({
  costsByDay,
  costsByModel,
  colors,
}: LLMCostsChartsProps): React.JSX.Element {
  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>Daily Spending Trend</CardTitle>
          <CardDescription>LLM costs over the past 7 days</CardDescription>
        </CardHeader>
        <CardContent>
          <ResponsiveContainer width="100%" height={300}>
            <BarChart data={costsByDay}>
              <CartesianGrid strokeDasharray="3 3" />
              <XAxis dataKey="date" />
              <YAxis />
              <Tooltip />
              <Bar dataKey="cost" fill="#3b82f6" />
            </BarChart>
          </ResponsiveContainer>
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Card>
          <CardHeader>
            <CardTitle>Cost by Model</CardTitle>
            <CardDescription>Spending breakdown by LLM model</CardDescription>
          </CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={300}>
              <PieChart>
                <Pie
                  data={costsByModel}
                  cx="50%"
                  cy="50%"
                  labelLine={false}
                  label={(entry) => {
                    const item = entry as unknown as { model?: string; cost?: number }
                    return `${item.model ?? 'Unknown'}: $${item.cost ?? 0}`
                  }}
                  outerRadius={80}
                  fill="#8884d8"
                  dataKey="cost"
                >
                  {costsByModel.map((_entry, index) => (
                    <Cell key={`cell-${index}`} fill={colors[index % colors.length]} />
                  ))}
                </Pie>
                <Tooltip />
              </PieChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Model Efficiency</CardTitle>
            <CardDescription>Tokens per dollar by model</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-sm">GPT-4</span>
              <span className="font-medium">2,845 tokens/$</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-sm">GPT-3.5</span>
              <span className="font-medium">18,923 tokens/$</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-sm">Embeddings</span>
              <span className="font-medium">50,000+ tokens/$</span>
            </div>
          </CardContent>
        </Card>
      </div>
    </>
  )
}
