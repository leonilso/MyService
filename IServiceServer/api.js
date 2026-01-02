import express from "express";
import mysql from "mysql2/promise";
import cors from "cors";
import http from "http";
import { Server } from "socket.io";
import jwt from "jsonwebtoken"
import bcrypt from "bcrypt"
import { config } from "dotenv";
import fetch from "node-fetch";

config();

const API_KEY = process.env.API_KEY;
const JWT_SECRET = process.env.JWT_SECRET;
const host = process.env.host;
const user = process.env.user;
const password = process.env.password;
const database = process.env.database;

async function criarHash(senha) {
  const saltRounds = 10;
  const hash = await bcrypt.hash(senha, saltRounds);
  return hash;
}

async function compararSenha(senhaDigitada, hashArmazenado) {
  const ok = await bcrypt.compare(senhaDigitada, hashArmazenado);
  return ok;
}

function getRoomName(user1, user2) {
  return [user1, user2].sort().join("-");
}

function isUserOnline(userId) {
  return usuariosConectados.has(userId);
}

function formatarPreco(valor){
  if(valor){
    return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
    minimumFractionDigits: 2,
  }).format(valor);
  } else {
    return valor;
  }
};


const app = express();
const PORT = 3000;

app.use(cors());
app.use(express.json());

let connection;
const usuariosConectados = new Map();

async function startServer() {
  connection = await mysql.createConnection({
    host: host,
    user: user,
    password: password,
    database: database,
  });

  const server = http.createServer(app);
  const io = new Server(server, {
    cors: {
      origin: '*',
      methods: ['GET', 'POST'],
    },
  });

  // io.use((socket, next) => {
  //   const token = socket.handshake.auth.token;

  //   if (!token) {
  //     return next(new Error('Token ausente'));
  //   }

  //   try {
  //     const user = jwt.verify(token, JWT_SECRET);
  //     socket.user = user;
  //     next();
  //   } catch (err) {
  //     return next(new Error('Token inválido'));
  //   }
  // });

  io.on("connection", (socket) => {
    socket.on("joinRoom", async ({ userId, toUserId }, callback) => {
      const room = getRoomName(userId, toUserId);
      socket.join(room);
      usuariosConectados.set(userId, socket.id);
      await connection.execute(
        "UPDATE MENSAGEM SET LEITURA = 1 WHERE ID_ROOM = ?", [room]
      );
      callback({ status: 'ok', room: room })
    });

    socket.on("sendMessage", async ({ userId, toUserId, message }) => {
      const room = getRoomName(userId, toUserId);
      const agora = new Date();
      let leitura = isUserOnline(toUserId)

      await connection.execute(
        "INSERT INTO MENSAGEM (ID_REMETENTE, ID_DESTINATARIO, CONTEUDO, ID_ROOM, DATA_HORA, LEITURA) VALUES (?, ?, ?, ?, ?, ?)",
        [userId, toUserId, message.CONTEUDO, room, agora, leitura]
      );
      io.to(room).emit("receiveMessage", {
        ID_REMETENTE: userId,
        CONTEUDO: message.CONTEUDO,
        DATA_HORA: agora
      });

      if (!leitura) {
        // 1. Buscar push token do destinatário
        const [rows] = await connection.execute(
          "SELECT TOKEN_SESSAO FROM USUARIO WHERE ID_USUARIO = ?",
          [toUserId]
        );

        const pushToken = rows[0]?.TOKEN_SESSAO;

        // 2. Enviar notificação se o token for válido
        if (pushToken && pushToken.startsWith("ExponentPushToken")) {
          await fetch("https://exp.host/--/api/v2/push/send", {
            method: "POST",
            headers: {
              Accept: "application/json",
              "Accept-Encoding": "gzip, deflate",
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              to: pushToken,
              sound: "default",
              title: "Nova mensagem",
              body: message.CONTEUDO,
              data: { userId },
            }),
          });
        }
      }
    });
    socket.on('leaveRoom', (room)=>{
      for (let [userId, socketId] of usuariosConectados) {
        if (socketId === socket.id) {
          usuariosConectados.delete(userId);
          break;
        }
      }
      socket.leave(room);
    });
    socket.on("disconnect", () => {

  });
  });

  


server.listen(PORT, () => {
    console.log(`Servidor rodando na porta ${PORT}`);
  });
}

app.get('/', (req, res) => {
  res.send('olá mundo');
});

app.get('/mensagens', async (req, res) => {
  const { user1, user2, limit, offset} = req.query;
  const room = getRoomName(user1, user2);
  try {
    const [mensagens] = await connection.execute(
      `SELECT * FROM MENSAGEM
       WHERE ID_ROOM = ?
       ORDER BY DATA_HORA DESC
       LIMIT ? OFFSET ?`,
      [room, Number(limit), Number(offset)]
    );
    res.json(mensagens);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/categoria', async (req, res) => {
  try {
    const [results] = await connection.query('SELECT * FROM CATEGORIA');
    const categorias = results.map(categoria => ({
      ...categoria,
      IMAGEM: categoria.IMAGEM?.toString('base64') || null
    }));
    res.json(categorias);
  } catch (err) {
    res.status(500).json({ erro: err.message });
  }
});





app.get('/servicos', async (req, res) => {
  const categoria = req.query.categoria;

  if (!categoria) {
    return res.status(400).json({ error: 'Categoria não encontrada' });
  }

  try {
    if (categoria === 'default') {
      const [results] = await connection.query('SELECT DISTINCT NOME, PRECO_BASE FROM SERVICO ORDER BY NOME ASC');
      const parsedResults = results.map((item) => ({
        ...item,
        PRECO_BASE: formatarPreco(item.PRECO_BASE)
      }));
      res.json(parsedResults);
    } else {
      const sql = `
        SELECT DISTINCT SERVICO.NOME,
        SERVICO.PRECO_BASE
        FROM SERVICO
        JOIN CATEGORIA ON SERVICO.ID_CATEGORIA = CATEGORIA.ID_CATEGORIA
        WHERE CATEGORIA.NOME = ?
        ORDER BY SERVICO.NOME ASC;
      `;
      const [results] = await connection.query(sql, [categoria]);
      const parsedResults = results.map((item) => ({
        ...item,
        PRECO_BASE: formatarPreco(item.PRECO_BASE)
      }));
      res.json(parsedResults);
    }
  } catch (err) {
    res.status(500).json({ erro: err.message });
  }
});


app.get('/servico', async (req, res) => {
  const servico = req.query.servicos;

  if (!servico) {
    return res.status(400).json({ error: 'Nenhum prestador nessa categoria' });
  }

  try {
      const sql = `
          SELECT 
            u.ID_USUARIO,
            u.NOME,
            u.AVALIACAO,
            u.TIPO_USUARIO,
            u.LOCALIZACAO,
            u.DATA_NASCIMENTO,
            u.GENERO,
            ps.PRECO AS PRECO_PRESTADOR,
            s.PRECO_BASE AS PRECO_BASE_SERVICO
          FROM USUARIO u
          JOIN PRESTADOR_SERVICO ps ON u.ID_USUARIO = ps.ID_PRESTADOR
          JOIN SERVICO s ON s.ID_SERVICO = ps.ID_SERVICO
          WHERE s.NOME = ?;
      `;
      const [results] = await connection.query(sql, [servico]);
      const parsedResults = results.map((item) => ({
        ...item,
        LOCALIZACAO: JSON.parse(item.LOCALIZACAO),
        PRECO_BASE_SERVICO: formatarPreco(item.PRECO_BASE_SERVICO),
        PRECO_PRESTADOR: formatarPreco(item.PRECO_PRESTADOR)
      }));

      res.json(parsedResults);
  } catch (err) {
    res.status(500).json({ erro: err.message });
  }
});

app.get('/users', async (req, res) => {
  const user = req.query.user;

  if (!user) {
    return res.status(400).json({ error: 'Usuário não informado' });
  }

  try {
      const sql = `
        SELECT 
          U.ID_USUARIO,
          U.NOME,
          U.EMAIL,
          U.TELEFONE,
          U.AVALIACAO,
          U.TIPO_USUARIO,
          U.LOCALIZACAO,
          U.DATA_NASCIMENTO,
          U.GENERO,
          E.BAIRRO,
          E.RUA,
          E.NUMERO,
          E.COMPLEMENTO,
          E.CIDADE,
          E.ESTADO,
          E.PAIS,
          E.CEP,
          S.ID_SERVICO,
          S.NOME AS NOME_SERVICO,
          S.DESCRICAO AS DESCRICAO_SERVICO,
          S.PRECO_BASE,
          A.ID_AVALIAZAO,
          A.CONTEUDO AS AVALIACAO_CONTEUDO,
          A.NOTA,
          UA.NOME AS NOME_AVALIADOR
        FROM USUARIO U
        LEFT JOIN ENDERECO E ON U.ID_USUARIO = E.ID_USUARIO
        LEFT JOIN PRESTADOR_SERVICO PS ON U.ID_USUARIO = PS.ID_PRESTADOR
        LEFT JOIN SERVICO S ON PS.ID_SERVICO = S.ID_SERVICO
        LEFT JOIN (
            SELECT *
            FROM AVALIACOES A1
            WHERE A1.NOTA = (
                SELECT MAX(A2.NOTA)
                FROM AVALIACOES A2
                WHERE A2.ID_PRESTADOR = A1.ID_PRESTADOR
            )
            LIMIT 1
        ) A ON U.ID_USUARIO = A.ID_PRESTADOR
        LEFT JOIN USUARIO UA ON A.ID_AVALIADOR = UA.ID_USUARIO
        WHERE U.ID_USUARIO = ?;
      `;
      
      const [results] = await connection.query(sql, [user]);
      const parsedResults = results.map((item) => ({
        ...item,
        LOCALIZACAO: JSON.parse(item.LOCALIZACAO)
      }));
      res.json(parsedResults);
  } catch (err) {
    res.status(500).json({ erro: err.message });
  }
});


app.get('/users/evaluations', async (req, res) => {
  const user = req.query.user;

  if (!user) {
    return res.status(400).json({ error: 'Usuário não informado' });
  }

  try {
      const sql = `
        SELECT 
          A.ID_AVALIAZAO,
          A.ID_AVALIADOR,
          A.ID_PRESTADOR,
          A.CONTEUDO,
          A.NOTA,
          A.DATA_AVALIACAO,
          U.NOME AS NOME_AVALIADOR
        FROM AVALIACOES A
        LEFT JOIN USUARIO U ON A.ID_AVALIADOR = U.ID_USUARIO
        WHERE A.ID_PRESTADOR = ?;
      `;
      
      const [results] = await connection.query(sql, [user]);
      res.json(results);
  } catch (err) {
    res.status(500).json({ erro: err.message });
  }
});

app.post('/create-account', async (req, res) => {
  const { nome, email, senha, telefone, tipo_usuario, genero, data_nascimento, avaliacao } = req.body;

  if (!nome || !email || !senha) {
    return res.status(400).json({ error: "Preencha todos os campos." });
  }

  try {
    const [rowsEmail] = await connection.execute("SELECT * FROM usuario WHERE email = ?", [email]);
    if (rowsEmail.length > 0) {
      return res.status(400).json({ error: "Email já cadastrado." });
    }

    const [rowsTel] = await connection.execute("SELECT * FROM usuario WHERE telefone = ?", [telefone]);
    if (rowsTel.length > 0) {
      return res.status(400).json({ error: "Telefone já cadastrado." });
    }

    const [dia, mes, ano] = data_nascimento.split('/');
    const dataISO = `${ano}-${mes}-${dia}`;
    const hashSenha = await criarHash(senha)
    await connection.execute(
      "INSERT INTO USUARIO (NOME, EMAIL, SENHA, TELEFONE, AVALIACAO, TIPO_USUARIO, DATA_NASCIMENTO, GENERO) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      [nome, email, hashSenha, telefone, avaliacao, tipo_usuario, dataISO, genero]
    );

    res.status(201).json({ message: "Usuário cadastrado com sucesso." });
  } catch (err) {
    res.status(500).json({ error: "Erro interno no servidor." });
  }
});

app.post('/login', async (req, res) => {
  const { login, senha} = req.body;

  if (!login || !senha) {
    return res.status(400).json({ error: "Preencha todos os campos." });
  }

  try {
    const [[usuario]] = await connection.execute("SELECT * FROM usuario WHERE email = ?", [login]);

    
    const senhaValida = await compararSenha(senha, usuario.SENHA);
    if (!senhaValida) {
      return res.status(400).json({ error: "Senha ou login incorretos." });
    }

    const [messages] = await connection.execute("SELECT * FROM usuario WHERE email = ?", [login]);

    res.status(200).json({ message: "Login realizado com sucesso.", data: usuario, messages: messages});
  } catch (err) {
    res.status(500).json({ error: "Erro interno no servidor." });
  }
});

app.post('/notificacao', async (req, res) => {
  const {id , token} = req.body;
  if (id && token) {
    try {
      await connection.execute(
        "UPDATE USUARIO SET TOKEN_SESSAO = ? WHERE ID_USUARIO = ?",
        [token, id]
      );
      res.status(200).json({ success: true, message: 'Sessão inciada!'});
    } catch (error) {
      res.status(500).json({ success: false, message: 'Erro no servidor', error });
    }
  }
})

app.post('/localizacao', async (req, res) => {
  const { id, localizacao } = req.body;
  const stringLocalizaocao = `${JSON.stringify(localizacao)}`
  if (id && localizacao) {
    try {
      await connection.execute(
        "UPDATE USUARIO SET LOCALIZACAO = ? WHERE ID_USUARIO = ?",
        [stringLocalizaocao, id]
      );
      res.status(200).json({ success: true, message: 'Localização atualizada!' });
    } catch (error) {
      res.status(500).json({ success: false, message: 'Erro no servidor', error });
    }
  } else {
    res.status(400).json({ success: false, message: 'Dados incompletos' });
  }
});

startServer();
