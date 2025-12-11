import { pool } from "../config/db.js";
import fetch from "node-fetch";

// Variables de entorno para servicios
const PAGOS_SERVICE_URL = process.env.PAGOS_SERVICE_URL || "http://localhost:4002";

// Crear pedido
const crearPedido = async (req, res) => {
  const { cliente = {}, direccion = {}, tipo_servicio, metodo_pago, monto_total, total, detalles = [] } = req.body;
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    let id_cliente = null;
    let id_direccion = null;

    // Registrar cliente para todos los tipos de servicio (local, llevar, domicilio)
    // Solo crear dirección si es domicilio
    // Siempre crear el cliente si viene información (incluso si el nombre es "Cliente")
    if (cliente && cliente.nombre && cliente.nombre.trim() !== "") {
      const q1 = `INSERT INTO clientes (nombre, telefono) VALUES ($1,$2) RETURNING id_cliente;`;
      const rCliente = await client.query(q1, [cliente.nombre.trim(), cliente.telefono || "Sin teléfono"]);
      id_cliente = rCliente.rows[0].id_cliente;
      console.log('✅ Cliente creado para pedido:', { id_cliente, nombre: cliente.nombre });
    } else {
      console.warn('⚠️ No se creó cliente porque no hay nombre válido:', cliente);
    }

    // Registrar dirección solo para domicilio
    if (tipo_servicio === "domicilio" && id_cliente) {
      const q2 = `INSERT INTO direcciones (id_cliente, calle_avenida, referencia) VALUES ($1,$2,$3) RETURNING id_direccion;`;
      const rDireccion = await client.query(q2, [id_cliente, direccion.calle_avenida || "Sin dirección", direccion.referencia || ""]);
      id_direccion = rDireccion.rows[0].id_direccion;
    }

    // Calcular monto final
    let montoFinal = (metodo_pago?.toLowerCase() === "efectivo") ? parseFloat(monto_total || total) : detalles.reduce((a, i) => a + (parseFloat(i.subtotal)||0), 0);
    if (isNaN(montoFinal)) montoFinal = 0;

    // Registrar pedido con fecha en zona horaria de Perú (America/Lima)
    // Usar NOW() y convertirlo directamente a la zona horaria de Perú
    // Esto obtiene la hora actual del servidor y la convierte a hora de Perú
    const q3 = `INSERT INTO pedidos (id_cliente, id_direccion, tipo_servicio, metodo_pago, monto_total, estado, fecha_pedido) 
                VALUES ($1,$2,$3,$4,$5,'pendiente',
                  (NOW() AT TIME ZONE 'America/Lima')
                ) RETURNING id_pedido;`;
    const rPedido = await client.query(q3, [id_cliente, id_direccion, tipo_servicio, metodo_pago, montoFinal]);
    const id_pedido = rPedido.rows[0].id_pedido;

    // Detalles
    if (detalles.length > 0) {
      const q4 = `INSERT INTO detalles_pedido (id_pedido, id_producto_mongo, nombre_producto, cantidad, precio_unitario, subtotal) VALUES ($1,$2,$3,$4,$5,$6);`;
      for (const item of detalles) {
        await client.query(q4, [id_pedido, item.id_producto_mongo, item.nombre_producto, item.cantidad, item.precio_unitario, item.subtotal]);
      }
    }

    await client.query("COMMIT");

    // Microservicio pagos
    try {
      const estadoPago = (metodo_pago?.toLowerCase() === "efectivo") ? "completado" : "pendiente";
      await fetch(`${PAGOS_SERVICE_URL}/pagos/crear`, {
        method:"POST",
        headers:{"Content-Type":"application/json"},
        body: JSON.stringify({ pedido_id:id_pedido, metodo_pago, monto_total:montoFinal, estado:estadoPago })
      });
    } catch (err) { console.error("⚠️ Error microservicio pagos:", err.message); }

    return res.status(201).json({ ok:true, id_pedido, monto_total:montoFinal });

  } catch (error) {
    await client.query("ROLLBACK");
    console.error("❌ Error crear pedido:", error.message);
    return res.status(500).json({ ok:false, error:error.message });
  } finally { client.release(); }
};

// Listar pedidos
const listarPedidos = async (req,res) => {
  try {
    // Primero verificar si existe la tabla de historial
    let tablaHistorialExiste = false;
    try {
      const checkTable = await pool.query(`
        SELECT EXISTS (
          SELECT FROM information_schema.tables 
          WHERE table_schema = 'public' 
          AND table_name = 'historial_estados_pedidos'
        )
      `);
      tablaHistorialExiste = checkTable.rows[0]?.exists || false;
    } catch (checkErr) {
      console.log("No se pudo verificar tabla historial:", checkErr.message);
      tablaHistorialExiste = false;
    }
    
    // Construir la consulta base
    // Usar COALESCE para obtener el nombre del cliente de la tabla clientes
    let q = `SELECT p.*, 
               COALESCE(c.nombre, 'Sin nombre') AS cliente_nombre, 
               d.calle_avenida,
               CASE 
                 WHEN p.fecha_pedido IS NOT NULL THEN 
                   (p.fecha_pedido::text || '-05:00')
                 ELSE NULL
               END AS fecha_pedido_iso`;
    
    // Agregar subconsultas de historial solo si la tabla existe
    if (tablaHistorialExiste) {
      q += `,
               COALESCE(
                 (SELECT trabajador_nombre FROM historial_estados_pedidos 
                  WHERE id_pedido = p.id_pedido 
                  ORDER BY fecha_cambio DESC LIMIT 1),
                 'N/A'
               ) AS ultimo_cambio_por,
               (SELECT fecha_cambio FROM historial_estados_pedidos 
                WHERE id_pedido = p.id_pedido 
                ORDER BY fecha_cambio DESC LIMIT 1) AS fecha_ultimo_cambio`;
    } else {
      q += `, 'N/A' AS ultimo_cambio_por, NULL AS fecha_ultimo_cambio`;
    }
    
    q += ` FROM pedidos p 
               LEFT JOIN clientes c ON c.id_cliente=p.id_cliente 
               LEFT JOIN direcciones d ON d.id_direccion=p.id_direccion 
               ORDER BY p.id_pedido;`;
    
    const r = await pool.query(q);
    // Usar fecha_pedido_iso para que el frontend lo interprete como hora de Perú
    const pedidos = r.rows.map(row => {
      const pedido = { ...row };
      if (row.fecha_pedido_iso) {
        // Convertir formato 'YYYY-MM-DD HH:MI:SS-05:00' a 'YYYY-MM-DDTHH:MI:SS-05:00'
        pedido.fecha_pedido = row.fecha_pedido_iso.replace(' ', 'T');
      }
      delete pedido.fecha_pedido_iso;
      return pedido;
    });
    res.json(pedidos);
  } catch(err){ 
    console.error("Error al listar pedidos:", err);
    res.status(500).json({ ok:false, error:err.message }); 
  }
};

// Obtener pedido por ID
const obtenerPedidoPorId = async (req,res) => {
  try {
    const r = await pool.query(`SELECT * FROM pedidos WHERE id_pedido=$1`, [req.params.id]);
    if(!r.rows.length) return res.status(404).json({ ok:false, message:"Pedido no encontrado" });
    const pedido = r.rows[0];

    // Consultar estado del pago desde el microservicio de pagos
    let estadoPago = "pendiente";
    try {
      console.log(`🔍 [PEDIDOS] Consultando estado de pago para pedido ${pedido.id_pedido} (tipo: ${typeof pedido.id_pedido})...`);
      
      // Intentar obtener el pago por pedido_id usando la ruta /por-pedido/:id
      const urlPago = `${PAGOS_SERVICE_URL}/pagos/por-pedido/${pedido.id_pedido}`;
      console.log(`📡 [PEDIDOS] Llamando a: ${urlPago}`);
      const resp = await fetch(urlPago);
      console.log(`📡 [PEDIDOS] Respuesta del servicio de pagos (por-pedido):`, resp.status, resp.statusText);
      
      if(resp.ok) {
        const data = await resp.json();
        console.log(`📦 [PEDIDOS] Datos del pago recibidos:`, JSON.stringify(data, null, 2));
        console.log(`📦 [PEDIDOS] Tipo de data:`, typeof data);
        console.log(`📦 [PEDIDOS] Keys de data:`, Object.keys(data));
        console.log(`📦 [PEDIDOS] data.estado:`, data.estado);
        console.log(`📦 [PEDIDOS] data.estado_pago:`, data.estado_pago);
        console.log(`📦 [PEDIDOS] Tipo de data.estado:`, typeof data.estado);
        
        // El estado puede venir en diferentes formatos
        estadoPago = data.estado || data.estado_pago || estadoPago;
        console.log(`✅ [PEDIDOS] Estado de pago obtenido para pedido ${pedido.id_pedido}:`, estadoPago);
        console.log(`✅ [PEDIDOS] Tipo de estadoPago:`, typeof estadoPago);
        console.log(`✅ [PEDIDOS] Estado normalizado (lowercase):`, estadoPago?.toString().toLowerCase());
      } else {
        // Si no se encuentra por pedido_id, intentar por ID directo
        console.warn(`⚠️ [PEDIDOS] No se encontró pago por pedido_id (${resp.status}), intentando por ID directo...`);
        const urlPago2 = `${PAGOS_SERVICE_URL}/pagos/${pedido.id_pedido}`;
        console.log(`📡 [PEDIDOS] Llamando a: ${urlPago2}`);
        const resp2 = await fetch(urlPago2);
        console.log(`📡 [PEDIDOS] Respuesta del servicio de pagos (por-id):`, resp2.status, resp2.statusText);
        
        if(resp2.ok) {
          const data2 = await resp2.json();
          console.log(`📦 [PEDIDOS] Datos del pago recibidos (por-id):`, JSON.stringify(data2, null, 2));
          estadoPago = data2.estado || data2.estado_pago || estadoPago;
          console.log(`✅ [PEDIDOS] Estado de pago obtenido (por ID directo) para pedido ${pedido.id_pedido}:`, estadoPago);
        } else {
          console.warn(`⚠️ [PEDIDOS] No se pudo obtener estado de pago para pedido ${pedido.id_pedido}:`, resp2.status);
          const errorText = await resp2.text();
          console.warn(`⚠️ [PEDIDOS] Error detallado:`, errorText);
        }
      }
    } catch(err) {
      console.error("⚠️ [PEDIDOS] Error al consultar microservicio pagos:", err.message);
      console.error("⚠️ [PEDIDOS] Stack trace:", err.stack);
    }
    
    console.log(`📊 [PEDIDOS] Estado de pago final para pedido ${pedido.id_pedido}:`, estadoPago);
    console.log(`📊 [PEDIDOS] Tipo de estadoPago final:`, typeof estadoPago);

    // Incluir el estado del pago en la respuesta
    const pedidoConPago = {
      ...pedido,
      estado_pago: estadoPago
    };

    res.json({ ok:true, pedido: pedidoConPago });
  } catch(err){ 
    console.error("❌ Error en obtenerPedidoPorId:", err);
    res.status(500).json({ ok:false, error:err.message }); 
  }
};

// Actualizar estado pedido
const actualizarEstadoPedido = async (req,res) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    
    const { estado, trabajador_id, trabajador_nombre } = req.body;
    const { id } = req.params;
    
    console.log("📥 Recibido actualizar estado:", { id, estado, trabajador_id, trabajador_nombre });
    
    if(!estado) return res.status(400).json({ ok:false, error:"Estado requerido" });
    const permitidos=["pendiente","en preparación","en preparacion","en camino","entregado"];
    if(!permitidos.includes(estado.toLowerCase())) return res.status(400).json({ ok:false, error:"Estado no permitido" });
    
    // Obtener el estado anterior
    const estadoAnterior = await client.query("SELECT estado FROM pedidos WHERE id_pedido=$1", [id]);
    const estadoPrev = estadoAnterior.rows[0]?.estado || "pendiente";
    
    // Actualizar estado del pedido
    await client.query("UPDATE pedidos SET estado=$1 WHERE id_pedido=$2",[estado,id]);
    
    // Crear tabla de historial si no existe (sin foreign key primero para evitar errores)
    try {
      await client.query(`
        CREATE TABLE IF NOT EXISTS historial_estados_pedidos (
          id_historial SERIAL PRIMARY KEY,
          id_pedido INTEGER NOT NULL,
          estado_anterior VARCHAR(50),
          estado_nuevo VARCHAR(50) NOT NULL,
          trabajador_id INTEGER,
          trabajador_nombre VARCHAR(255),
          fecha_cambio TIMESTAMP DEFAULT (NOW() AT TIME ZONE 'America/Lima')
        )
      `);
    } catch (createErr) {
      // Si la tabla ya existe o hay otro error, continuar
      console.log("Tabla de historial ya existe o error al crearla:", createErr.message);
    }
    
    // Registrar en historial
    const valoresHistorial = [id, estadoPrev, estado, trabajador_id || null, trabajador_nombre || null];
    console.log("💾 Guardando en historial:", valoresHistorial);
    
    await client.query(`
      INSERT INTO historial_estados_pedidos (id_pedido, estado_anterior, estado_nuevo, trabajador_id, trabajador_nombre)
      VALUES ($1, $2, $3, $4, $5)
    `, valoresHistorial);
    
    await client.query("COMMIT");
    console.log("✅ Estado actualizado y guardado en historial");
    res.json({ ok:true, message:"Estado actualizado" });
  } catch(err){ 
    await client.query("ROLLBACK");
    res.status(500).json({ ok:false, error:err.message }); 
  } finally {
    client.release();
  }
};

// Seguimiento por pedido_id
const seguimientoPedido = async (req,res) => {
  try {
    const q = `
      SELECT p.id_pedido,p.estado AS estadoPedido,p.tipo_servicio,p.metodo_pago,p.monto_total,p.fecha_pedido,c.nombre AS cliente_nombre,d.calle_avenida,d.referencia
      FROM pedidos p
      LEFT JOIN clientes c ON p.id_cliente=c.id_cliente
      LEFT JOIN direcciones d ON p.id_direccion=d.id_direccion
      WHERE p.id_pedido=$1 LIMIT 1;`;
    const r = await pool.query(q,[req.params.id]);
    if(!r.rows.length) return res.status(404).json({ ok:false, message:"Pedido no encontrado" });
    const pedido=r.rows[0];

    // Microservicio pagos
    let estadoPago="pendiente";
    try {
      const resp = await fetch(`${PAGOS_SERVICE_URL}/pagos/${pedido.id_pedido}`);
      if(resp.ok){ const data=await resp.json(); estadoPago=data.estado||estadoPago; }
    } catch(err){ console.error("⚠️ Error microservicio pagos:", err.message); }

    return res.json({ ok:true, pedido:{
      idPedido:pedido.id_pedido,
      estadoPedido:pedido.estadopedido,
      estadoPago,
      tipoServicio:pedido.tipo_servicio,
      metodoPago:pedido.metodo_pago,
      monto_total:pedido.monto_total,
      fecha_pedido:pedido.fecha_pedido,
      cliente_nombre:pedido.cliente_nombre,
      direccion:pedido.calle_avenida,
      referencia:pedido.referencia
    }});
  } catch(err){ console.error(err.message); return res.status(500).json({ ok:false, error:err.message }); }
};

// Seguimiento por cliente (pedido activo)
const seguimientoPorCliente = async (req,res)=>{
  try{
    const q=`SELECT p.id_pedido,p.estado AS estadoPedido,p.tipo_servicio,p.metodo_pago,p.monto_total,p.fecha_pedido FROM pedidos p WHERE p.id_cliente=$1 AND p.estado!='entregado' ORDER BY p.fecha_pedido DESC LIMIT 1;`;
    const r=await pool.query(q,[req.params.idCliente]);
    if(!r.rows.length) return res.json({ ok:false, pedido:null });
    const pedido=r.rows[0];

    let estadoPago="pendiente";
    try{
      const resp=await fetch(`http://localhost:4002/pagos/${pedido.id_pedido}`);
      if(resp.ok){ const data=await resp.json(); estadoPago=data.estado||estadoPago; }
    }catch(err){ console.error(err.message); }

    return res.json({ ok:true, pedido:{
      idPedido:pedido.id_pedido,
      estadoPedido:pedido.estadopedido,
      estadoPago,
      tipoServicio:pedido.tipo_servicio,
      metodoPago:pedido.metodo_pago,
      monto_total:pedido.monto_total,
      fecha_pedido:pedido.fecha_pedido
    }});
  }catch(err){ console.error(err.message); return res.status(500).json({ ok:false, error:err.message }); }
};

export const PedidoController={
  crearPedido,
  listarPedidos,
  obtenerPedidoPorId,
  actualizarEstadoPedido,
  seguimientoPedido,
  seguimientoPorCliente
};
