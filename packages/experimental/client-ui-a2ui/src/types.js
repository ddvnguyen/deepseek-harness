export const A2UI_PROTOCOL_VERSION = '1.0'
export const TRUSTED_A2UI_CATALOG_ID = 'https://multica.ai/catalogs/a2ui/v1.json'
export const TRUSTED_A2UI_COMPONENTS = ['Column','Row','Card','Text','Badge','Metric','DataTable','DiffSummary','Tabs','Divider','AcEvidenceReport','Button','TextField','Select','Checkbox','Form']
const trustedComponentSet = new Set(TRUSTED_A2UI_COMPONENTS)
export function isTrustedA2uiComponent(name){return trustedComponentSet.has(name)}
const MESSAGE_TYPE_KEYS = ['createSurface','updateComponents','updateDataModel','deleteSurface']
const messageTypeSet = new Set(MESSAGE_TYPE_KEYS)
function fail(code,message){return {ok:false,diagnosis:{code,message}}}
function checkVersion(container,messages){
  if(container.version!==undefined && container.version!==A2UI_PROTOCOL_VERSION) return {code:'unsupported-version',message:`unsupported a2ui protocol version ${JSON.stringify(container.version)}; expected "${A2UI_PROTOCOL_VERSION}"`}
  for(const message of messages){const record=message; if(record.version!==undefined && record.version!==A2UI_PROTOCOL_VERSION) return {code:'unsupported-version',message:`unsupported a2ui protocol version ${JSON.stringify(record.version)}; expected "${A2UI_PROTOCOL_VERSION}"`}}
  return undefined
}
export function normalizeA2uiMessages(parsed){
  if(Array.isArray(parsed)) return {messages:parsed}
  if(typeof parsed!=='object' || parsed===null) return {error:'expected a JSON object or array of A2UI messages'}
  const record=parsed
  if(Array.isArray(record.messages)) return {messages:record.messages}
  if(typeof record.message==='object' && record.message!==null && !Array.isArray(record.message)) return {messages:[record.message]}
  const keys=Object.keys(record)
  if(keys.length>0 && keys.every(key=>messageTypeSet.has(key))) return {messages:[record]}
  return {error:'expected { messages: [...] }, { message: {...} }, a message array, or a single message object'}
}
export function validateA2uiMessages(messages,containerVersion,containerCatalogId){
  if(!Array.isArray(messages)) return fail('not-object','a2ui messages must be an array')
  if(messages.length===0) return fail('empty-messages','a2ui payload contains no messages')
  if(containerCatalogId!==undefined && containerCatalogId!==TRUSTED_A2UI_CATALOG_ID) return fail('untrusted-catalog',`untrusted a2ui catalog id ${JSON.stringify(containerCatalogId)}`)
  const normalized=[]
  for(const raw of messages){
    if(typeof raw!=='object' || raw===null || Array.isArray(raw)) return fail('not-object','each a2ui message must be a JSON object')
    const message=raw
    const keys=Object.keys(message).filter(key=>messageTypeSet.has(key))
    if(keys.length===0) return fail('unknown-message-type',`unknown message type; expected one of ${MESSAGE_TYPE_KEYS.join(', ')}`)
    for(const key of keys){
      const body=message[key]
      if(key==='createSurface'){const catalogId=body?.catalogId; if(catalogId!==undefined && catalogId!==TRUSTED_A2UI_CATALOG_ID) return fail('untrusted-catalog',`untrusted a2ui catalog id ${JSON.stringify(catalogId)}`); continue}
      if(key!=='updateComponents') continue
      const components=body?.components
      if(!Array.isArray(components)) continue
      for(const component of components){
        if(typeof component!=='object' || component===null) continue
        const name=component?.component
        if(typeof name!=='string' || !isTrustedA2uiComponent(name)) return fail('untrusted-component', typeof name==='string' ? `component ${JSON.stringify(name)} is not in the trusted a2ui catalog` : `component must be a string in the trusted a2ui catalog; received ${JSON.stringify(name)}`)
        const data=component?.data
        if(typeof data==='object' && data!==null && 'component' in data){
          const nested=data?.component
          if(typeof nested!=='string' || !isTrustedA2uiComponent(nested)) return fail('untrusted-component', typeof nested==='string' ? `component ${JSON.stringify(nested)} is not in the trusted a2ui catalog` : `component must be a string in the trusted a2ui catalog; received ${JSON.stringify(nested)}`)
        }
      }
    }
    normalized.push(message)
  }
  const versionError=checkVersion({version:containerVersion},normalized)
  if(versionError!==undefined) return {ok:false,diagnosis:versionError}
  const explicitCreates=new Map()
  for(const message of normalized){
    const create=message.createSurface
    if(typeof create!=='object' || create===null) continue
    const surfaceId=create?.surfaceId
    if(typeof surfaceId!=='string' || explicitCreates.has(surfaceId)) continue
    explicitCreates.set(surfaceId,{...create,catalogId:TRUSTED_A2UI_CATALOG_ID})
  }
  const created=new Set()
  const stamped=[]
  for(const message of normalized){
    const next={...message,version:A2UI_PROTOCOL_VERSION}
    const create=next.createSurface
    if(typeof create==='object' && create!==null){
      const surfaceId=create?.surfaceId
      if(typeof surfaceId==='string'){if(created.has(surfaceId)) continue; created.add(surfaceId)}
      next.createSurface={...create,catalogId:TRUSTED_A2UI_CATALOG_ID}
      stamped.push(next)
      continue
    }
    const update=next.updateComponents
    if(typeof update==='object' && update!==null){
      const surfaceId=update?.surfaceId
      if(typeof surfaceId==='string' && !created.has(surfaceId)){
        created.add(surfaceId)
        const declared=explicitCreates.get(surfaceId)
        stamped.push({version:A2UI_PROTOCOL_VERSION,createSurface:declared ?? {surfaceId,catalogId:TRUSTED_A2UI_CATALOG_ID}})
      }
    }
    stamped.push(next)
  }
  return {ok:true,payload:{version:A2UI_PROTOCOL_VERSION,catalogId:TRUSTED_A2UI_CATALOG_ID,messages:stamped}}
}
export function validateA2uiPayload(body){
  let parsed
  try{parsed=JSON.parse(body)}catch{return fail('not-json','a2ui block is not valid JSON')}
  return validateA2uiValue(parsed)
}
export function validateA2uiValue(parsed){
  if(typeof parsed!=='object' || parsed===null) return fail('not-object','a2ui block must be a JSON object or array of messages')
  const normalized=normalizeA2uiMessages(parsed)
  if('error' in normalized) return fail('not-object',normalized.error)
  const container=Array.isArray(parsed)?{}:parsed
  return validateA2uiMessages(normalized.messages,container.version,container.catalogId)
}
export function formatA2uiUserAction(action){
  const ACTION_MARKER='a2ui:userAction'
  return `${ACTION_MARKER} ${JSON.stringify(action)}`
}
