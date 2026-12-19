// Bundled by the same verified report-web workspace as the report WebView.
import { chartVM, chartOption, chartRows } from './src/lib/chat/chartCard.js'
import { requestsTable } from './src/lib/chat/analysisPanel.js'
import { comparisonCharts, trendOption } from './src/lib/chat/reportChart.js'
import { init, use } from 'echarts/core'
import { GridComponent, LegendComponent, TooltipComponent } from 'echarts/components'
import { SVGRenderer } from 'echarts/renderers'
import { BarChart, BoxplotChart, LineChart, PieChart, ScatterChart } from 'echarts/charts'

use([GridComponent, LegendComponent, TooltipComponent, SVGRenderer, BarChart, BoxplotChart, LineChart, PieChart, ScatterChart])

// Preserve the report engine’s data and category order. Adapt text and
// spacing to the current answer width, not the width of the desktop window.
const precise = new Intl.NumberFormat('ko-KR',{maximumSignificantDigits:17})
const compactTicks = new Intl.NumberFormat('ko-KR',{notation:'compact',maximumFractionDigits:1})
const tickLabel = (v,small) => {
  if (typeof v!=='number' || !Number.isFinite(v)) return ''
  if (v!==0 && Math.abs(v)<.001) return v.toExponential(1)
  if (Math.abs(v)>= (small?10000:10000000)) return compactTicks.format(v)
  return precise.format(v)
}
// Similar work centres and shifts often differ only by their trailing code.
// Fit both ends, and disambiguate labels that only differ in the middle.
function shortLabels(names, pixels) {
  const limit = Math.max(4, Math.floor((pixels-4)/12))
  const shortened = names.map(name=>{
    const s=Array.from(name)
    // Leave short dates and numeric ranges intact. Six glyphs such as
    // "12월 1일" are much narrower than six full-width Korean characters.
    const required=s.reduce((w,c)=>w+(/[0-9]/.test(c)?8:/[ ./:-]/.test(c)?5:12),0)
    if(s.length<=limit || required<=pixels-3) return name
    const right=Math.min(4,Math.floor(limit/2))
    return s.slice(0,limit-right-1).join('').trimEnd()+'…'+s.slice(-right).join('').trimStart()
  })
  const freq=new Map()
  for (const name of shortened) freq.set(name,(freq.get(name)||0)+1)
  const labels=new Map(names.map((name,i)=>{
    const label=shortened[i]
    if(freq.get(label)===1) return [name,label]
    const prefix=(i+1)+'·'
    return [name,prefix+Array.from(label).slice(-Math.max(1,limit-prefix.length)).join('')]
  }))
  return name=>labels.get(String(name)) ?? name
}
function decorate(vm, width, height) {
  const option = chartOption(vm)
  const compact = width < 480
  const font = 'Pretendard, "Malgun Gothic", sans-serif'
  option.animation = false
  // The heading already exposes both axis labels even on a narrow pane.
  option.color = ['#255bd7','#138273','#bd611c','#8255bd','#bb3f5c','#17768d','#72563c','#57677e']
  option.textStyle = {fontFamily:font,fontSize:12,color:'#334155'}
  if (option.tooltip) Object.assign(option.tooltip,{
    renderMode:'richText',confine:true,backgroundColor:'#fff',borderColor:'#dbe0e8',
    textStyle:{color:'#202634',fontFamily:font,fontSize:12},
    axisPointer:{type:vm.chartKind==='bar'||vm.chartKind==='column'?'shadow':'line',
      shadowStyle:{color:'rgba(37,91,215,0.06)'},lineStyle:{color:'#8796af',type:'dashed'}}
  })
  if (option.tooltip?.valueFormatter) {
    option.tooltip.valueFormatter = v => typeof v === 'number' && Number.isFinite(v)
      ? precise.format(v) + (vm.unit ? ' '+vm.unit : '') : ''
  }
  if(option.legend) {
    const names=(vm.pie||vm.series).map(s=>s.name)
    const span=Math.max(70,Math.min(152, Math.floor((width-54)/Math.min(names.length,3))-36))
    Object.assign(option.legend,{
      type:'scroll',left:'center',width:Math.max(130,width-40),itemGap:16,itemWidth:13,itemHeight:9,
      textStyle:{color:'#354053',fontFamily:font,fontSize:12,width:span,overflow:'truncate'},
      tooltip:{show:true,renderMode:'richText',confine:true},
      pageIconSize:11,formatter:shortLabels(names,span)
    })
  }
  if(vm.pie){
    const ring=option.series[0]
    ring.radius=compact?['30%','61%']:['36%','65%']
    ring.itemStyle={borderWidth:2,borderColor:'#fff',borderRadius:3}
    ring.label={...ring.label,show:!compact && vm.pie.length<=12,width:Math.min(130,width*.17),overflow:'truncate',color:'#394961',fontSize:12}
    if(compact && vm.pie.length<=6) ring.label={show:true,position:'inside',fontWeight:600,
        fontSize:11,formatter:({percent})=>percent>=12?Math.round(percent)+'%':'',color:'#fff'}
    ring.stillShowZeroSum=false
    ring.avoidLabelOverlap=true
    ring.labelLayout={hideOverlap:true}
    return option
  }
  const bar=vm.chartKind==='bar'
  const many=vm.series.length>1
  const dense=vm.categories.length>Math.max(5,Math.floor(width/68))
  const fmt=precise
  const maxText=compact?65:Math.min(158,Math.floor(width*.25))
  if(compact){option.xAxis.name='';option.yAxis.name=''}
  // Inverse category axes place their end label on top of the x-axis zero.
  if(bar)option.yAxis.name=''
  option.grid={top:many?(compact||bar?44:66):(compact||bar?14:38),left:compact?6:12,right:compact?20:26,bottom:option.xAxis.name?36:10,containLabel:true}
  for(const [axis,isX] of [[option.xAxis,true],[option.yAxis,false]]){
    const category=axis.type==='category'
    axis.axisLine={show:true,lineStyle:{color:'#b9c5d5'}}
    axis.axisTick={show:false}
    axis.axisLabel={...axis.axisLabel,fontSize:compact?11:12,
      fontFamily:font,margin:9,hideOverlap:true,overflow:'truncate',color:'#485569',
      width:category?(isX?Math.max(82,Math.min(120,(width-110)/Math.max(1,vm.categories.length)-6)):maxText):maxText}
    if(category)axis.axisLabel.formatter=shortLabels(vm.categories,axis.axisLabel.width)
    if(category && isX && dense)axis.axisLabel.interval='auto'
    if(!isX && category && height>=vm.categories.length*21+90)axis.axisLabel.interval=0
    axis.nameTextStyle={...axis.nameTextStyle,fontFamily:font,fontSize:12,color:'#3b4759',align:isX?'center':'left',width:Math.max(94,width-148),overflow:'truncate'}
    if(!category){
      axis.splitLine={show:true,lineStyle:{color:'#e7ebf2',type:'dashed'}}
      axis.splitNumber=isX ? Math.max(2,Math.min(6,Math.floor((width-(bar?maxText:40))/84))) : 4
      axis.axisLabel.formatter=v=>tickLabel(v,compact)
    }
    if(!isX)axis.nameGap=11
  }
  if(vm.chartKind==='scatter'){
    for(const s of option.series) Object.assign(s,{symbolSize:7,itemStyle:{opacity:.76}})
  }
  for(const s of option.series){
    s.emphasis={focus:'series'}
    if(s.type==='line'){
      s.lineStyle={width:2.35}
      s.symbol='circle'
      s.symbolSize=6
      if(s.areaStyle) s.areaStyle.opacity=.09
    }else if(s.type==='bar'){
      s.barMaxWidth=bar?24:36
      s.itemStyle={borderRadius:bar?[0,4,4,0]:[4,4,0,0]}
      const enoughSpace=bar ? height > vm.categories.length*vm.series.length*27+76 : !dense && width >= vm.categories.length*vm.series.length*68+100
      if(enoughSpace && !compact && s.data.length && s.data.every(v=>v==null|| (typeof v==='number' && v>=0 && fmt.format(v).length<10))){
        if(bar)option.grid.right=94
        s.label={show:true,position:bar?'right':'top',color:'#26354b',fontFamily:font,fontWeight:600,fontSize:12,
          formatter:({value})=>typeof value==='number'?fmt.format(value):''}
        s.labelLayout={hideOverlap:true}
      }
    }
  }
  return option
}
// Preserve the web engine's grouping and column order. Retain precision in the
// value view and tooltip for small measurements and exact inspection counts.
function valuesFor(vm) {
  const table=chartRows(vm)
  const format=v=>typeof v==='number'?precise.format(v):''
  if(vm.pie) table.rows=vm.pie.map(p=>[p.name,format(p.value)])
  else if(vm.boxes) table.rows=vm.series.flatMap(s=>vm.categories.map((c,i)=>[c,s.name,...(s.values[i]??Array(5).fill(null)).map(format)]))
  else if(vm.chartKind==='scatter') table.rows=vm.series.flatMap(s=>s.points.map(([x,y])=>[s.name,format(x),format(y)]))
  else table.rows=vm.series.map(s=>[s.name,...s.values.map(format)])
  return table
}
export function mount(host, card) {
  const vm = chartVM(card)
  if (!vm || vm.donuts) throw Error('Invalid graph')
  return { values:valuesFor(vm), ...observe(host,(w,h)=>decorate(vm,w,h)) }
}
function observe(host, option) {
  let chart
  let width=0, height=0
  function paint() {
    if (!host.clientWidth || !host.clientHeight) return
    if (!chart) {
      chart = init(host,null,{renderer:'svg'})
    } else if (width!==host.clientWidth || height!==host.clientHeight) chart.resize()
    else return
    chart.setOption(option(host.clientWidth,host.clientHeight),{notMerge:true})
    width=host.clientWidth
    height=host.clientHeight
  }
  const observer = new ResizeObserver(paint)
  try { paint(); observer.observe(host) }
  catch(e) { chart?.dispose(); throw e }
  return { dispose(){ observer.disconnect(); chart?.dispose() } }
}

// Same unit, date, gap, plan/actual and grouping rules as the installed Report.
// For prose only promote measurements. Keep identifiers and totals in the table.
const measurable = /수량|생산량|출하량|입고량|매출|금액|비용|단가|매입|실적|계획|목표|비율|횟수|시간|건수|건수량|불량\s*수|가동률|불량률|달성률|재고|증감|원가|전력|사용량|온도|전류|전압|점수|비중|PPM|MTBF|MTTR|[%₩]/i
export function comparisonViews(table, question = '') {
  if (requestsTable(question) || table.partial || table.rows.length !== table.count ||
    table.count < 2 || table.count > 100 || table.total.length) return []
  const [nameLabel,...columns] = table.headers
  if (!columns.length || columns.length > 13 || columns.some(c=>!c || Object.hasOwn(Object.prototype,c) || c==='prototype') ||
    new Set(columns).size !== columns.length) return []
  if (table.rows.some(r=>!r[0] || /^(?:합계|총합계?|총계|소계|전체|total|grand total|subtotal)$/i.test(r[0]) ||
    r.length!==columns.length+1)) return []
  const rows=table.rows.map(([name,...data])=>({name,values:Object.fromEntries(columns.map((c,i)=>[c,data[i]]))}))
  const views=comparisonCharts({kind:'comparison',nameLabel,title:table.title,columns,rows})
  if (views.some(v=>v.series.length > 2 || v.series.some(s=>
    (!table.comparison && !s.unit && !measurable.test(s.label)) ||
    s.values.some(n=>n!==null && (!Number.isFinite(n)||Math.abs(n)>Number.MAX_SAFE_INTEGER))
  ))) return []
  return views
}
export function mountTrend(host,view) {
  return observe(host,width=>{
    const opts=trendOption(view)
    // The category axis aligns its two outer ticks with the plot's edges.
    // Keep half of each full date visible even with the side panels open.
    const edge = text => Math.ceil(Array.from(text).reduce((n,ch)=>n+(/[0-9]/.test(ch) ? 8 : /[ ./()-]/.test(ch) ? 5 : 13),0)/2)+5
    const names = opts.xAxis.data
    opts.grid.left = Math.max(8,edge(names[0])-14)
    opts.grid.right = edge(names[names.length-1])
    opts.grid.top=32
    opts.yAxis.splitNumber=4
    opts.yAxis.axisLabel.formatter=n=>tickLabel(n,width<440)
    opts.xAxis.axisLabel.margin=12
    opts.xAxis.axisLabel.hideOverlap=true
    const last = names.length-1
    const space = Math.max(1,width-opts.grid.left-opts.grid.right-36)
    const labelWidth=2*Math.max(...names.map(edge))
    const step = Math.max(1,Math.ceil(labelWidth*last/space))
    opts.xAxis.axisLabel.interval=i=>i===0 || i===last || (i%step===0 && i+step<=last)
    opts.xAxis.axisLabel.showMinLabel=true
    opts.xAxis.axisLabel.showMaxLabel=true
    return opts
  })
}
