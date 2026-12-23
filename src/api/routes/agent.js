import { randomUUID } from "node:crypto";
import { Router } from "express";
import { requireAuth } from "../middlewares/auth.js";
import { pool } from "../../db/client.js";
import { getFlagWithConfig, getRulesByFlagConfigId, getPrerequisitesByFlagConfigId, createFlag, updateFlagConfig, createRule } from "../../db/queries.js";
import { matchesTargetingRule, validateTargetingRule } from "../../lib/targeting.js";

const router = Router();
const sessions = new Map();
const ttlMs = 30 * 60 * 1000;

function sessionFor(req) {
  const s = sessions.get(req.body.sessionId);
  if (!s || s.userId !== req.user.id || Date.now() - s.updatedAt > ttlMs) return null;
  s.updatedAt = Date.now();
  return s;
}

async function getScope(userId, projectId, environmentId) {
  const { rows } = await pool.query(`SELECT p.id AS project_id, p.name AS project_name, e.id AS environment_id, e.name AS environment_name FROM projects p JOIN environments e ON e.project_id=p.id WHERE p.id=$1 AND p.user_id=$2 AND e.id=$3`, [projectId, userId, environmentId]);
  return rows[0] ?? null;
}

async function scopedFlags(s) {
  const { rows } = await pool.query(`SELECT f.id,f.key,f.name,f.description,fc.is_active,fc.default_rollout FROM flags f JOIN flag_configs fc ON fc.flag_id=f.id WHERE f.project_id=$1 AND fc.environment_id=$2 ORDER BY f.name`, [s.projectId, s.environmentId]);
  return rows;
}

async function inspectFlag(s, flagId) {
  const { rows } = await pool.query(`SELECT f.id,f.key,f.name,f.description,fc.id AS config_id,fc.is_active,fc.default_rollout FROM flags f JOIN projects p ON p.id=f.project_id JOIN flag_configs fc ON fc.flag_id=f.id WHERE f.id=$1 AND p.id=$2 AND p.user_id=$3 AND fc.environment_id=$4`, [flagId,s.projectId,s.userId,s.environmentId]);
  const flag=rows[0]; if (!flag) return null;
  const [rules, prerequisites] = await Promise.all([getRulesByFlagConfigId(flag.config_id),getPrerequisitesByFlagConfigId(flag.config_id)]);
  return {...flag,rules,prerequisites};
}

function toolDefinitions(confirmed) {
  const read=[
    {type:"function",function:{name:"get_project_context",description:"Read scoped project, environment, available flags and flag config when editing.",parameters:{type:"object",properties:{flagId:{type:"string"}},additionalProperties:false}}},
    {type:"function",function:{name:"preview_targeting",description:"Validate a proposed targeting configuration and show results for representative contexts. Does not write.",parameters:{type:"object",properties:{isActive:{type:"boolean"},defaultRollout:{type:"integer",minimum:0,maximum:100},rules:{type:"array",items:{type:"object",properties:{fieldName:{type:"string"},operator:{type:"string",enum:["in","contains","startsWith","endsWith","matches"]},values:{type:"array",items:{type:"string"}},serve:{type:"boolean"},rolloutPercent:{type:["integer","null"],minimum:0,maximum:100}},required:["fieldName","operator","values","serve","rolloutPercent"],additionalProperties:false}}},required:["isActive","defaultRollout","rules"],additionalProperties:false}}},
  ];
  if (!confirmed) return read;
  return [...read,
    {type:"function",function:{name:"create_flag",description:"Create the proposed flag in the scoped project. Use only after user confirmed the exact plan.",parameters:{type:"object",properties:{key:{type:"string"},name:{type:"string"},description:{type:"string"},tags:{type:"array",items:{type:"string"}}},required:["key","name"],additionalProperties:false}}},
    {type:"function",function:{name:"apply_flag_configuration",description:"Set activation, default rollout and complete ordered targeting rules for a flag in the scoped environment. Only after user confirmation.",parameters:{type:"object",properties:{flagId:{type:"string"},isActive:{type:"boolean"},defaultRollout:{type:"integer",minimum:0,maximum:100},rules:{type:"array",items:{type:"object",properties:{fieldName:{type:"string"},operator:{type:"string",enum:["in","contains","startsWith","endsWith","matches"]},values:{type:"array",items:{type:"string"}},serve:{type:"boolean"},rolloutPercent:{type:["integer","null"],minimum:0,maximum:100}},required:["fieldName","operator","values","serve","rolloutPercent"],additionalProperties:false}}},required:["flagId","isActive","defaultRollout","rules"],additionalProperties:false}}}
  ];
}

async function executeTool(s,name,args) {
  if(name==="get_project_context") return {projectId:s.projectId,environmentId:s.environmentId,flags:await scopedFlags(s),selectedFlag:args.flagId?await inspectFlag(s,args.flagId):null,targetingOperators:["in","contains","startsWith","endsWith","matches"]};
  if(name==="preview_targeting") {
    const errors=args.rules.map(r=>validateTargetingRule(r)).filter(Boolean);
    if(errors.length) return {valid:false,errors};
    const flag=s.flagId?await inspectFlag(s,s.flagId):null;
    const samples=args.rules.flatMap(r=>r.values.slice(0,1).map(v=>({userId:"preview-user",attributes:{[r.fieldName]:v}})));
    const results=samples.map(c=>({context:c,proposed:args.isActive&&args.rules.some(r=>matchesTargetingRule(r.operator,r.values,c.attributes[r.fieldName])&&r.serve)}));
    const plan={flagId:s.flagId,config:args}; s.pendingPlan=plan; s.needsConfirmation=true;
    return {valid:true,existingFlag:flag?.key??null,configuration:args,sampleResults:results,confirmationRequired:true};
  }
  if(name==="create_flag") {
    const key=args.key.trim().toLowerCase();
    const existing=await pool.query("SELECT id FROM flags WHERE project_id=$1 AND key=$2",[s.projectId,key]);
    if(existing.rowCount) throw new Error("That flag key already exists in this project");
    const flag=await createFlag(s.projectId,key,args.name.trim(),args.description??null,args.tags??[]);
    return {created:true,flag};
  }
  if(name==="apply_flag_configuration") {
    const target=await inspectFlag(s,args.flagId); if(!target) throw new Error("Flag is outside the confirmed project/environment scope");
    const errors=args.rules.map(r=>validateTargetingRule(r)).filter(Boolean); if(errors.length) throw new Error(errors.join("; "));
    const client=await pool.connect();
    try { await client.query("BEGIN"); await client.query("UPDATE flag_configs SET is_active=$1,default_rollout=$2 WHERE id=$3",[args.isActive,args.defaultRollout,target.config_id]); await client.query("DELETE FROM targeting_rules WHERE flag_config_id=$1",[target.config_id]); for(let i=0;i<args.rules.length;i++){const r=args.rules[i];await client.query("INSERT INTO targeting_rules(flag_config_id,field_name,operator,values,serve,rollout_percent,priority) VALUES($1,$2,$3,$4,$5,$6,$7)",[target.config_id,r.fieldName,r.operator,r.values,r.serve,r.rolloutPercent,i]);} await client.query("COMMIT"); return {applied:true,flagId:args.flagId,ruleCount:args.rules.length}; } catch(e){await client.query("ROLLBACK");throw e;} finally{client.release();}
  }
  throw new Error("Unknown tool");
}

async function callOpenAI(messages,tools) {
  if(!process.env.OPENAI_API_KEY) throw new Error("Set OPENAI_API_KEY in src/.env to enable the agent");
  if(!process.env.OPENAI_MODEL) throw new Error("Set OPENAI_MODEL in src/.env to choose the model");
  const response=await fetch("https://api.openai.com/v1/chat/completions",{method:"POST",headers:{Authorization:`Bearer ${process.env.OPENAI_API_KEY}`,"Content-Type":"application/json"},body:JSON.stringify({model:process.env.OPENAI_MODEL,messages,tools,tool_choice:"auto"})});
  const data=await response.json(); if(!response.ok) throw new Error(data.error?.message||"OpenAI request failed"); return data.choices[0].message;
}

router.post("/agent/session",requireAuth,async(req,res)=>{
  const {projectId,environmentId,flagId}=req.body;
  if(!await getScope(req.user.id,projectId,environmentId)) return res.status(404).json({message:"Project or environment not found"});
  if(flagId){const {rows}=await pool.query("SELECT id FROM flags WHERE id=$1 AND project_id=$2",[flagId,projectId]);if(!rows.length)return res.status(404).json({message:"Flag not found"});}
  const sessionId=randomUUID(); sessions.set(sessionId,{id:sessionId,userId:req.user.id,projectId,environmentId,flagId:flagId??null,confirmed:false,messages:[{role:"system",content:"You are FlipFlag's feature flag agent. Use tools to inspect project context and preview a complete proposed configuration. Ask concise clarifying questions when required details are missing. Explain exact flag key, environment, targeting attributes/operators/values, serve result, rollout percentage, and default behavior. Never claim changes were made before tools return success. Before any write, present the exact plan and ask the user to confirm. The backend enables write tools only after confirmation."}],updatedAt:Date.now()});
  res.status(201).json({sessionId});
});

router.post("/agent/chat",requireAuth,async(req,res)=>{
  const s=sessionFor(req); if(!s)return res.status(404).json({message:"Agent session expired"});
  const {message,confirm}=req.body;
  if(confirm){if(!s.pendingPlan)return res.status(409).json({message:"There is no previewed plan to confirm"});s.confirmed=true;s.messages.push({role:"user",content:"I confirm the exact plan you presented. Proceed with the necessary writes."});}
  else {if(typeof message!=="string"||!message.trim())return res.status(400).json({message:"message is required"});s.messages.push({role:"user",content:message.trim()});}
  try {let assistant;for(let i=0;i<6;i++){assistant=await callOpenAI(s.messages,toolDefinitions(s.confirmed));s.messages.push(assistant);if(!assistant.tool_calls?.length)break;for(const call of assistant.tool_calls){let result;try{result=await executeTool(s,call.function.name,JSON.parse(call.function.arguments));}catch(e){result={error:e.message};}s.messages.push({role:"tool",tool_call_id:call.id,content:JSON.stringify(result)});}}res.json({message:assistant?.content??"Done.",confirmed:s.confirmed,needsConfirmation:Boolean(s.needsConfirmation&&!s.confirmed)});}catch(e){res.status(502).json({message:e.message});}
});

export default router;
