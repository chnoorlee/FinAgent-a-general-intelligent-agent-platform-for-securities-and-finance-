// Only adapters construct URLs and headers. Never forward a visitor's request.
const hosts=new Set([
  'np-anotice-stock.eastmoney.com','search-api-web.eastmoney.com',
  'vip.stock.finance.sina.com.cn','datacenter.eastmoney.com','push2.eastmoney.com',
  'datacenter-web.eastmoney.com','push2his.eastmoney.com'
])
const maxBytes=512*1024

export async function readSource(url,{request=fetch,headers={},charset='utf-8',timeout=4200}={}){
  const target=new URL(url)
  if(target.protocol!=='https:'||!hosts.has(target.hostname)||target.port||target.username||target.password)
    throw Error('Unexpected data source')
  const response=await request(target.href,{redirect:'error',credentials:'omit',signal:AbortSignal.timeout(timeout),
    headers:{'User-Agent':'Mozilla/5.0 (compatible; FinAgent/1.0)',Accept:'application/json,text/plain,*/*',...headers}})
  if(response.status!==200||Number(response.headers.get('content-length'))>maxBytes){
    await response.body?.cancel()
    throw Error('Unavailable source')
  }
  const decoder=new TextDecoder(charset,{fatal:true})
  let size=0,text=''
  for await(const chunk of response.body){
    size+=chunk.byteLength
    if(size>maxBytes)throw Error('Oversized source')
    text+=decoder.decode(chunk,{stream:true})
  }
  return text+decoder.decode()
}
